'use strict';

// Ybtianke Studio inside the app (MERGE.md): the Blender add-on where shots are fixed and checked, carried by the installer in
// resources/studio/app and set up in Documents\Ybtianke Studio (jobs, finished, tmp, help, models, app). The app and Studio talk
// through files only: the shots in jobs/ (and jobs/<package>/work/site.json for shots from the website), app/settings/open.json
// (the app asks Studio to open a shot), app/settings/now.json (what the tasker is doing, written by Studio), the job state files
// and the finished ZIPs. No server, no port.
//
// The shot list mirrors Studio's own rules (addon/model3d_studio/jobs.py Job.status, upload.py finished_zip / uploaded) by
// reading the same files; what changes them (unpacking ZIPs, hand-in to USB, the upload mark) is done by Studio's own Python
// modules (studio-helper.py, studio.py), never by a copy of that logic. Kept apart from Electron so it can be tested.

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { spawn: nodeSpawn, execFile } = require('child_process');
const { parseJson, readJson, safeParse, same, writeJsonAtomic, isLink, isDir, isFile, fileStamp, sha256File } = require('./files');
const { recoverRepairs } = require('./repairs');
const { readJob, MARK_REQUEST } = require('./shots');
const { install, installPlan, installed, relink } = require('./install');
const { NAME_RE } = require('../shared/shots');

/** Studio's heartbeat older than this: Blender is not responding (it writes every ~3 s, a long render step can pause it) */
const LIVE_STALE_MS = 45_000;

/** A read-only review copy (backend/studio/review.js): jobs/.incoming/review-<12 hex>/<shot>, which Studio lists apart and opens read-only */
const REVIEW_RE = /^review-[0-9a-f]{12}\/[a-z0-9]+(?:_[a-z0-9]+)*-\d+$/;
const FOLDERS = ['jobs', 'finished', 'tmp', 'help', 'models'];
const STEPS = ['choose', 'prepare', 'work', 'check'];
const BLENDER_ARGS = ['--app-template', 'Model3D', '--offline-mode', '--disable-autoexec', '--window-maximized'];
const HELPER = path.join(__dirname, 'studio-helper.py');
const FINDING_RE = /^[a-z0-9_]{1,60}$/;
const MOST_FRAMES = 1_000_000;
/** How long each helper command may take: a hand-in copies many GB onto a slow stick */
const HELPER_TIMEOUTS = { drives: 60e3, mark: 2 * 60e3, swap: 15 * 60e3, unpack: 60 * 60e3, import: 60 * 60e3, 'hand-in': 8 * 60 * 60e3 };
/** The finished ZIPs' digests kept (the oldest read goes first) */
const SHA_KEEP = 500;

class StudioError extends Error {
    constructor(code, zh, en, details = '') {
        super(en || code);
        this.code = code;
        this.zh = zh || en;
        this.en = en;
        this.details = details;
    }
}
const studioOpen = () => new StudioError('studio-open', 'Ybtianke Studio 已打开，它会自己解压这些 ZIP。', 'Ybtianke Studio is open; it unpacks these ZIPs itself.');

/** now.json, checked: only the agreed keys, in their agreed shapes (null when it is not a now.json) */
function cleanNow(v) {
    if (!v || typeof v !== 'object') return null;
    const check = v.check && typeof v.check === 'object' ? {
        outcome: typeof v.check.outcome === 'string' ? v.check.outcome.slice(0, 20) : null,
        score: typeof v.check.score === 'number' && Number.isFinite(v.check.score) ? v.check.score : null,
        parts: v.check.parts && typeof v.check.parts === 'object' ? { fail: Number(v.check.parts.fail) || 0, warn: Number(v.check.parts.warn) || 0 } : null,
        at: typeof v.check.at === 'string' ? v.check.at.slice(0, 40) : null
    } : null;
    return {
        package: typeof v.package === 'string' && NAME_RE.test(v.package) ? v.package : null,
        step: STEPS.includes(v.step) ? v.step : 'choose',
        checking: v.checking === true,
        check,
        active: v.active === true,
        at: typeof v.at === 'string' ? v.at.slice(0, 40) : ''
    };
}

/** The part of now.json the shot list depends on (not the time it was written) */
const listKey = (n) => (n ? [n.package, n.checking, n.active, n.check && [n.check.outcome, n.check.score, n.check.at]] : null);

/**
 * root: Documents\Ybtianke Studio; source: the Studio app folder the installer carries (resources/studio/app), '' when this
 * build has none; spawn / run: child processes (tests pass stubs); onChange(kind): the shots or now.json changed
 * @param {{root: string, source?: string, spawn?: typeof nodeSpawn, run?: typeof runFile,
 *   onChange?: (kind: string) => void, onExit?: (result: {code?: number | null, error?: boolean}) => void,
 *   keep?: {get?: (key: string, fallback: number) => unknown, set?: (key: string, pid: number) => void, isBlender?: (pid: number) => boolean},
 *   window?: {id?: string, exe?: string, name?: string}, log?: (event: unknown) => void}} options
 */
function createStudio({ root, source = '', spawn = nodeSpawn, run = runFile, onChange = () => {}, onExit = () => {}, keep = {}, window = {}, log = () => {} }) {
    const app = path.join(root, 'app');
    const settings = path.join(app, 'settings');
    let child = null;
    let installing = null;
    let relinked = false;
    let lastNow; // undefined: the first look always tells
    let watchers = [];
    let poll = null;
    let words = null; // cards.json of the add-on, kept while the file is the same

    /** The words of Studio's problem cards (the installed add-on's, else the installer's copy): { cards, fallback, shared } or null */
    const cardWords = () => {
        for (const base of [app, source]) {
            const file = base ? path.join(base, 'addon', 'model3d_studio', 'cards.json') : '';
            const stamp = file ? fileStamp(file) : null;
            if (!stamp) continue;
            if (words && words.file === file && same(words.stamp, stamp)) return words.data;
            const data = readJson(file);
            if (data && data.cards && typeof data.cards === 'object') { words = { file, stamp, data }; return data; }
        }
        return null;
    };

    const own = () => {
        const v = readJson(path.join(app, 'version.json'), {});
        let installation = null;
        try { installation = fs.readFileSync(path.join(settings, 'installation'), 'ascii').trim() || null; } catch (_) { installation = null; }
        return { tool: v.tool ? String(v.tool) : '', qc: v.qc !== undefined ? String(v.qc) : null, blender: v.blender ? String(v.blender) : '', installation };
    };
    const python = () => {
        const dir = path.join(app, 'blender');
        let found = '';
        try {
            for (const d of fs.readdirSync(dir).sort()) {
                const p = path.join(dir, d, 'python', 'bin', 'python.exe');
                if (/^\d/.test(d) && isFile(p)) { found = p; break; }
            }
        } catch (_) { found = ''; }
        return found;
    };
    const blender = () => path.join(app, 'blender', 'blender.exe');
    const sourceVersion = () => (source && isFile(path.join(source, 'version.json')) ? fs.readFileSync(path.join(source, 'version.json'), 'utf8') : '');

    /** Is Studio there to use (installed in the folder, or about to be)? */
    function state() {
        const installed = isFile(path.join(app, 'version.json')) && isFile(blender());
        const v = own();
        const bundled = sourceVersion();
        return {
            root, installed, version: v.tool, installing: Boolean(installing), bundled: Boolean(bundled),
            bundledVersion: bundled ? String((safeParse(bundled) || {}).tool || '') : '',
            running: running(), python: Boolean(python()), live: live()
        };
    }

    /**
     * What the open Studio says of itself (tmp/studio-status.json, written every few seconds while Blender runs: studio.py
     * heartbeat): a long task and how far it is, and stale: true when it stopped writing (Blender not responding). null when
     * Studio is closed or is a version that does not write it.
     */
    function live() {
        const p = pid();
        if (!p) return null;
        const s = readJson(path.join(root, 'tmp', 'studio-status.json'), null);
        if (!s || typeof s !== 'object' || Number(s.pid) !== p) return null;
        const at = Date.parse(String(s.at || ''));
        const words = (w) => (w && typeof w === 'object' ? { zh: String(w.zh || '').slice(0, 300), en: String(w.en || '').slice(0, 300) } : null);
        return {
            busy: s.busy ? String(s.busy).slice(0, 80) : null,
            progress: typeof s.progress === 'number' && s.progress >= 0 && s.progress <= 1 ? s.progress : null,
            error: words(s.error),
            stale: Number.isFinite(at) && Date.now() - at > LIVE_STALE_MS
        };
    }

    /** Close a Studio that stopped responding (Blender ended at once: what was not saved is lost). → true when it was open */
    function forceClose() {
        const p = pid();
        if (!p) return false;
        try { process.kill(p); } catch (_) { return false; }
        if (keep.set) keep.set('studioPid', 0);
        onChange('state');
        return true;
    }

    // ---------- Setting up the folder ----------

    /**
     * The folders, and app/ from the installer when it brings a newer Studio or another Blender / FFmpeg (install.js
     * installPlan; settings kept, the old version to app/previous). A Studio that updated itself past the installer's is kept
     */
    function setup(progress = () => {}) {
        // an unwritable folder is an error answer (shown, the rest of the app still starts), never a throw at startup
        try { return setupNow(progress); } catch (e) { return Promise.reject(e); }
    }
    function setupNow(progress) {
        for (const d of FOLDERS) fs.mkdirSync(path.join(root, d), { recursive: true });
        fs.mkdirSync(settings, { recursive: true });
        if (!running()) recoverRepairs(root);
        const want = sourceVersion();
        if (!want) return Promise.resolve({ changed: false, missing: !isFile(path.join(app, 'version.json')) });
        const wants = safeParse(want) || {};
        const { have, big } = installed(app);
        let plan = installPlan(have, wants, big);
        if (!plan && !isFile(blender())) plan = { parts: false, blender: true, ffmpeg: false };
        if (!plan) {
            // an older set-up's full copy of Blender and FFmpeg: linked to the installer's, once, while Studio is closed
            if (!running() && !relinked) {
                relinked = true;
                relink(source, app).then((r) => { if (r.linked) log(`studio: ${r.linked} files of Blender and FFmpeg now stored once (${Math.round(r.bytes / 1048576)} MB)`); }).catch(() => {});
            }
            return Promise.resolve({ changed: false });
        }
        if (running()) return Promise.reject(new StudioError('studio-open', '请先关闭 Ybtianke Studio，再重新打开本应用以完成更新。', 'Close Ybtianke Studio, then open the app again to finish its update.'));
        // Studio's own swap (update._replace) with the installer's add-on, which knows the parts it brings
        const swap = (staging) => helperWith('swap', [staging], { addon: path.join(source, 'addon') });
        installing ||= install({ source, app, had: have, wants, plan, progress, swap })
            .catch((e) => { throw e instanceof StudioError ? e : new StudioError(e.code || 'swap', e.zh, e.en || String(e.message || e), e.details || ''); })
            .finally(() => { installing = null; });
        return installing;
    }

    // ---------- The shots ----------

    /**
     * The finished ZIPs' digests (upload.finished_zip): read as a stream beside the app, never while it waits; the list shows a
     * ZIP being read with verifying: true and is told again ('shots') once all are known
     */
    const shas = new Map();
    const hashing = new Map();
    function zipSha(p, key) {
        if (shas.has(key)) { const v = shas.get(key); shas.delete(key); shas.set(key, v); return v; }
        if (!hashing.has(key)) {
            hashing.set(key, sha256File(p).catch(() => '').then((v) => {
                shas.set(key, v);
                while (shas.size > SHA_KEEP) shas.delete(shas.keys().next().value);
            }).finally(() => {
                hashing.delete(key);
                if (!hashing.size) onChange('shots');
            }));
        }
        return null;
    }
    /** The list once every finished ZIP in it is read: for what must be sure (an upload, its checks) */
    async function listVerified() {
        for (let i = 0; i < 5; i++) {
            const now = list();
            if (!hashing.size) return now;
            await Promise.all([...hashing.values()]);
        }
        return list();
    }

    function jobNames(jobs) {
        try { return fs.readdirSync(jobs).sort(); } catch (err) {
            if (err.code !== 'ENOENT') log(err);
            return [];
        }
    }

    /** A single stat identifies a regular file and its exact stamp, even when Studio is replacing ZIPs. */
    function pendingZips(jobs, names) {
        const done = readJson(path.join(jobs, '.unpacked.json'), {});
        const pending = new Map();
        for (const name of names) {
            if (!/\.zip$/i.test(name)) continue;
            try {
                const info = fs.statSync(path.join(jobs, name), { bigint: true });
                if (!info.isFile()) continue;
                const stamp = [Number(info.size), info.mtimeNs];
                if (!same(done[name], stamp)) pending.set(name, stamp);
            } catch (err) {
                if (err.code !== 'ENOENT') log(err);
            }
        }
        return pending;
    }

    /** The shots in jobs/, as Studio sees them; ZIPs not unpacked yet are listed apart (Studio unpacks them when it lists) */
    function list() {
        const jobs = path.join(root, 'jobs');
        const names = jobNames(jobs);
        const v = own();
        const cards = cardWords();
        const shots = names.filter((n) => NAME_RE.test(n) && !isLink(path.join(jobs, n)) && isDir(path.join(jobs, n)))
            .map((n) => readJob(root, path.join(jobs, n), v, zipSha, cards));
        const pending = pendingZips(jobs, names);
        const zips = [...pending.keys()];
        const zipErrors = {};
        for (const [name, stamp] of pending) {
            const e = unpackErrors.get(name);
            if (e && same(e.stamp, stamp)) zipErrors[name] = { zh: e.zh, en: e.en };
        }
        return { shots, zips, zipErrors, finished: path.join(root, 'finished'), jobs };
    }

    /**
     * Unpack the ZIPs waiting in jobs/ with Studio's own rules (never while Studio is open: it unpacks them itself),
     * keeping why one could not be used so the list can say it instead of "waiting"
     */
    const unpackErrors = new Map();
    let unpacking = null;
    /** @type {Promise<void>} */
    let lock = Promise.resolve();
    /**
     * Serialize changes to jobs/. Two simultaneous imports could both see a new shot.
     * @template T
     * @param {() => Promise<T>} work
     */
    function exclusive(work) {
        const run = lock.then(work, work);
        lock = run.then(() => {}, () => {});
        return run;
    }
    /**
     * Studio's unpack, now: the helper's whole answer, with errors for every ZIP it could not take. Call it inside exclusive().
     * Never while Studio is open (its own lists unpack them, and the two would race): { ok: false, code: 'studio-open' }
     */
    async function unpackNow() {
        if (running()) return { ok: false, code: 'studio-open', zh: studioOpen().zh, en: studioOpen().en, errors: [] };
        const jobs = path.join(root, 'jobs');
        const stamps = pendingZips(jobs, jobNames(jobs));
        const r = await helper('unpack');
        const errors = r.ok ? r.errors || [] : [...stamps.keys()].map((zip) => ({ zip, ...r }));
        for (const name of stamps.keys()) unpackErrors.delete(name);
        for (const e of errors) {
            const stamp = stamps.get(e.zip);
            if (stamp) unpackErrors.set(e.zip, { zh: e.zh, en: e.en, stamp });
        }
        return { ...r, errors };
    }
    function unpack() {
        if (running()) return Promise.resolve([]);
        if (unpacking) return unpacking;
        unpacking = exclusive(unpackNow).then((r) => r.errors).finally(() => { unpacking = null; });
        return unpacking;
    }

    /** The list, after unpacking any ZIP not tried yet (so a ZIP never just waits) */
    async function listFresh() {
        const now = list();
        if (!running() && python() && now.zips.some((n) => !now.zipErrors[n])) {
            await unpack().catch(() => {});
            return list();
        }
        return now;
    }

    /** One shot's facts the app keeps for it: jobs/<package>/work/site.json */
    function siteOf(pkg) {
        if (!NAME_RE.test(String(pkg || ''))) return null;
        const v = readJson(path.join(root, 'jobs', pkg, 'work', 'site.json'));
        return v && typeof v.taskId === 'string' ? v : null;
    }
    function setSite(pkg, value) {
        if (!NAME_RE.test(pkg) || !isDir(path.join(root, 'jobs', pkg))) throw new StudioError('no-shot', '没有这个镜头。', 'There is no such shot.');
        writeJsonAtomic(path.join(root, 'jobs', pkg, 'work', 'site.json'), value);
    }

    /**
     * Shots from a USB stick or a shared folder: shot folders (copied whole, but never their work/ folder: local state comes
     * from no one else), batch or shot ZIPs (copied into jobs/, Studio's unpacking then runs), or a folder holding those.
     * → { added: [names], there: [names], skipped: [names] }
     */
    async function add(paths) {
        const jobs = path.join(root, 'jobs');
        fs.mkdirSync(jobs, { recursive: true });
        /** @type {{ added: string[], there: string[], skipped: string[], errors: string[], waiting?: boolean }} */
        const out = { added: [], there: [], skipped: [], errors: [] };
        /** @type {Array<[string, string]>} */
        const todo = [];
        for (const p of paths.map(String)) {
            if (isLink(p)) { out.skipped.push(path.basename(p)); continue; }
            if (isFile(p) && /\.zip$/i.test(p)) todo.push(['zip', p]);
            else if (isDir(p) && NAME_RE.test(path.basename(p))) todo.push(['dir', p]);
            else if (isDir(p)) {
                // a folder of shots (Model3D-jobs on a stick)
                const inner = fs.readdirSync(p).map((n) => path.join(p, n)).filter((q) => !isLink(q));
                const found = inner.filter((q) => (isDir(q) && NAME_RE.test(path.basename(q))) || (isFile(q) && /\.zip$/i.test(q)));
                if (!found.length) out.skipped.push(path.basename(p));
                for (const q of found) todo.push([isDir(q) ? 'dir' : 'zip', q]);
            } else out.skipped.push(path.basename(p));
        }
        let zips = 0;
        for (const [kind, p] of todo) {
            const name = path.basename(p);
            const target = path.join(jobs, name);
            if (kind === 'dir') {
                if (fs.existsSync(target)) { out.there.push(name); continue; }
                const part = path.join(jobs, `.${name}.part`);
                await fsp.rm(part, { recursive: true, force: true });
                await fsp.cp(p, part, {
                    recursive: true, force: false, errorOnExist: true, preserveTimestamps: true,
                    filter: (src) => {
                        const rel = path.relative(p, src).split(path.sep);
                        return !isLink(src) && !(rel[0] && rel[0].toLowerCase() === 'work');
                    }
                });
                fs.renameSync(part, target);
                out.added.push(name);
            } else {
                if (fs.existsSync(target) && fs.statSync(target).size === fs.statSync(p).size && await sha256File(target) === await sha256File(p)) { out.there.push(name); continue; }
                const part = `${target}.part`;
                await fsp.copyFile(p, part);
                fs.renameSync(part, target);
                out.added.push(name);
                zips += 1;
            }
        }
        // Studio open: the ZIPs wait in jobs/ for Studio's own list to unpack them
        if (zips && running()) out.waiting = true;
        else if (zips) out.errors = await unpack();
        onChange('shots');
        return out;
    }

    // ---------- Studio's own Python ----------

    /** studio-helper.py with Studio's Python: one line of JSON back */
    const helper = (command, ...args) => helperWith(command, args);
    /** addon: another add-on folder to take Studio's modules from (the installer's, for swap) */
    async function helperWith(command, args, { addon = '' } = {}) {
        const py = python();
        if (!py) throw new StudioError('no-studio', '没有安装 Ybtianke Studio。', 'Ybtianke Studio is not installed.');
        const code = fs.readFileSync(HELPER, 'utf8');
        const env = { ...pyEnv(), ...(addon ? { MODEL3D_HELPER_ADDON: addon } : {}) };
        const { stdout } = await run(py, ['-I', '-s', '-c', code, root, command, ...args], { cwd: root, env, timeout: HELPER_TIMEOUTS[command] || 30 * 60e3 });
        const line = String(stdout).trim().split(/\r?\n/).pop() || '';
        try { return JSON.parse(line); } catch (_) { return { ok: false, zh: '出错了。', en: 'Something went wrong.', details: String(stdout).slice(-2000) }; }
    }

    /** studio.py COMMAND (selftest, update, go-back): its own words, line by line */
    async function studioPy(...args) {
        const py = python();
        if (!py) throw new StudioError('no-studio', '没有安装 Ybtianke Studio。', 'Ybtianke Studio is not installed.');
        const r = await run(py, ['-s', path.join(app, 'studio.py'), ...args], { cwd: root, env: pyEnv(), timeout: 30 * 60e3, okCodes: [0, 1] });
        return { ok: r.code === 0, lines: String(r.stdout || '').split(/\r?\n/).filter((l) => l.trim()).slice(-200) };
    }

    function pyEnv() {
        const keep = ['SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER', 'USERNAME', 'USERPROFILE', 'COMPUTERNAME'];
        /** @type {NodeJS.ProcessEnv} */
        const env = {};
        for (const [k, v] of Object.entries(process.env)) if (keep.includes(k.toUpperCase())) env[k] = v;
        const sys = process.env.SystemRoot || 'C:\\Windows';
        return { ...env, PATH: `${sys}\\System32;${sys}`, TEMP: path.join(root, 'tmp'), TMP: path.join(root, 'tmp'), PYTHONUTF8: '1', PYTHONNOUSERSITE: '1', PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' };
    }

    // ---------- Opening Studio ----------

    function running() {
        if (child && child.exitCode === null && !child.killed) return true;
        const pid = Number(keep.get ? keep.get('studioPid', 0) : 0);
        if (!pid) return false;
        let alive = true;
        try { process.kill(pid, 0); } catch (_) { alive = false; }
        if (alive && keep.isBlender) alive = keep.isBlender(pid);
        if (!alive && keep.set) keep.set('studioPid', 0);
        return alive;
    }

    /** Blender's process id while Studio is open, else 0 (the "Send Studio screenshot" finds its window by it) */
    function pid() {
        if (!running()) return 0;
        if (child && child.exitCode === null && !child.killed) return child.pid || 0;
        return Number(keep.get ? keep.get('studioPid', 0) : 0) || 0;
    }

    /** The problem Studio shows first for a shot's last check, or null (see topProblem) */
    function problemOf(pkg) {
        const folder = path.join(root, 'jobs', String(pkg || ''));
        if (!NAME_RE.test(String(pkg || '')) || !isDir(folder) || isLink(folder)) return null;
        return readJob(root, folder, own(), zipSha, cardWords()).top;
    }

    /**
     * Open Studio; with a shot, Studio opens that shot (app/settings/open.json; also when it is open already). A review key
     * (REVIEW_RE) opens that review copy read-only. at: where in the shot to stand, only for a real shot: { problem: true } (the first
     * problem of its last check, from its result.json) or { card: finding id, frame: number }; Studio decides what it can do
     */
    async function open(pkg = '', at = null) {
        if (pkg && !NAME_RE.test(pkg) && !REVIEW_RE.test(pkg) && pkg !== 'practice') throw new StudioError('no-shot', '没有这个镜头。', 'There is no such shot.');
        if (installing) await installing;
        if (!isFile(blender())) throw new StudioError('no-studio', '没有安装 Ybtianke Studio。', 'Ybtianke Studio is not installed.');
        if (pkg) {
            const where = NAME_RE.test(pkg) && at && typeof at === 'object' ? placeOf(at, pkg) : {};
            writeJsonAtomic(path.join(settings, 'open.json'), { package: pkg, at: new Date().toISOString(), ...where });
        }
        if (running()) return { started: false };
        // an update that was cut off is finished or undone first, as Start Model3D.bat does
        if (fs.existsSync(path.join(app, '.update-journal'))) {
            const py = python();
            if (py) { try { await run(py, ['-I', path.join(app, 'recover.py')], { cwd: root, env: pyEnv(), timeout: 10 * 60e3, okCodes: [0, 1] }); } catch (_) { /* below */ } }
            if (fs.existsSync(path.join(app, '.update-journal'))) throw new StudioError('interrupted', '上次更新没有完成，请联系分发人员。', 'The last Studio update did not finish. Contact your coordinator.');
        }
        fs.mkdirSync(path.join(root, 'tmp'), { recursive: true });
        /** @type {NodeJS.ProcessEnv} */
        const env = {};
        for (const [k, v] of Object.entries(process.env)) if (!/^(ELECTRON_|NODE_|PYTHONHOME$|PYTHONPATH$|MODEL3D_SAMPLE$)/i.test(k)) env[k] = v;
        Object.assign(env, {
            BLENDER_SYSTEM_SCRIPTS: path.join(app, 'scripts'), BLENDER_USER_RESOURCES: path.join(settings, 'blender'),
            PYTHONNOUSERSITE: '1', PYTHONDONTWRITEBYTECODE: '1', TEMP: path.join(root, 'tmp'), TMP: path.join(root, 'tmp')
        });
        if (window.id) Object.assign(env, { MODEL3D_APP_ID: window.id, MODEL3D_APP_EXE: window.exe || '', MODEL3D_APP_NAME: window.name || '' });
        const c = spawn(blender(), BLENDER_ARGS, { cwd: root, env, stdio: 'ignore', windowsHide: false, detached: false });
        child = c;
        if (keep.set && c.pid) keep.set('studioPid', c.pid);
        c.on('error', () => { if (child === c) child = null; onExit({ error: true }); });
        c.on('exit', (code) => {
            if (child === c) child = null;
            if (keep.set) keep.set('studioPid', 0);
            onExit({ code });
            onChange('shots');
            applyMarks().catch(() => {});
        });
        return { started: true, pid: c.pid };
    }

    /** { card, frame } of the request, in the shapes Studio takes (nowfile.py read_request); nothing that is not one of them */
    function placeOf(at, pkg) {
        const where = {};
        const card = at.problem === true ? (problemOf(pkg) || {}).id : at.card;
        if (typeof card === 'string' && FINDING_RE.test(card)) where.card = card;
        if (Number.isInteger(at.frame) && at.frame >= 0 && at.frame <= MOST_FRAMES) where.frame = at.frame;
        return where;
    }

    /**
     * The upload marks asked for while Studio held a shot (work/mark-request.json, see studio-helper.py mark), written into
     * Studio's state once it is closed (the helper drops a request whose ZIP was made again since)
     */
    async function applyMarks() {
        if (running() || !python()) return;
        const jobs = path.join(root, 'jobs');
        let names = [];
        try { names = fs.readdirSync(jobs).filter((n) => NAME_RE.test(n) && isFile(path.join(jobs, n, 'work', MARK_REQUEST))); } catch (_) { names = []; }
        let done = 0;
        for (const n of names) {
            const ask = readJson(path.join(jobs, n, 'work', MARK_REQUEST), {});
            try { if ((await helper('mark', n, String(ask.to || 'website'), 'request')).ok) done += 1; } catch (_) { /* tried at the next close */ }
        }
        if (done) onChange('shots');
    }

    // ---------- What Studio writes: now.json, the shots, the finished ZIPs ----------

    function readNow() {
        const v = readJson(path.join(settings, 'now.json'));
        return v ? cleanNow(v) : null;
    }

    /** Watch now.json (and jobs/, finished/ for the list); fs.watch with a slow poll behind it, since watches can miss */
    /** @type {{ now: NodeJS.Timeout | undefined, shots: NodeJS.Timeout | undefined }} */
    let watchTimers = { now: undefined, shots: undefined };
    function watch(onNow) {
        stopWatching();
        const t = watchTimers;
        const look = () => {
            clearTimeout(t.now);
            t.now = setTimeout(() => {
                const now = readNow();
                if (same(now, lastNow)) return;
                const before = lastNow;
                lastNow = now;
                onNow(now);
                // what the shot list shows follows Studio, also one the app did not start: another shot, a check that began or
                // ended, the tasker leaving (Studio writes it as it closes); not the heartbeat every minute
                if (before !== undefined && !same(listKey(before), listKey(now))) shots();
            }, 150);
        };
        const shots = () => { clearTimeout(t.shots); t.shots = setTimeout(() => onChange('shots'), 500); };
        /** @type {Array<[string, import('node:fs').WatchListener<string>]>} */
        const targets = [[settings, (_e, f) => { if (!f || String(f).startsWith('now.json')) look(); }], [path.join(root, 'jobs'), shots], [path.join(root, 'finished'), shots]];
        for (const [dir, fn] of targets) {
            try {
                fs.mkdirSync(dir, { recursive: true });
                const watcher = fs.watch(dir, { persistent: false }, fn);
                watcher.on('error', err => { log(err); watcher.close(); });
                watchers.push(watcher);
            } catch (err) { log(err); }
        }
        poll = setInterval(look, 5000);
        if (poll.unref) poll.unref();
        look();
    }
    function stopWatching() {
        for (const w of watchers) { try { w.close(); } catch (_) { /* gone */ } }
        watchers = [];
        clearInterval(poll);
        poll = null;
        clearTimeout(watchTimers.now);
        clearTimeout(watchTimers.shots);
        watchTimers = { now: undefined, shots: undefined };
    }

    /** The shot, from shots (a list the caller read once, for one action) or a fresh list */
    const shotOf = (pkg, shots) => (pkg ? (shots || list().shots).find((s) => s.package === pkg) || null : null);
    return {
        root, app, settings, state, setup, list, listFresh, listVerified, unpack, unpackNow, exclusive, add, siteOf, setSite, open, running, pid, readNow, watch, stopWatching,
        helper, studioPy, applyMarks, forceClose,
        /** The shot's passed ZIP in finished/ ('' when none, or while it is still being read: pass shots from listVerified()) */
        finishedZip(pkg, shots) {
            const shot = shotOf(pkg, shots);
            return shot && shot.zip && !shot.zip.verifying ? path.join(root, 'finished', shot.zip.name) : '';
        },
        /**
         * What Studio's last check of a shot said, as the site's upload fields: studioScore, studioOutcome (passed | failed |
         * unfinished | unchecked), studioChecker (Studio's QC version), studioVersion (Studio's own version). {} for no shot
         */
        checkFields(pkg, shots) {
            const shot = shotOf(pkg, shots);
            if (!shot) return {};
            const v = own();
            const c = shot.check;
            const outcome = !c ? 'unchecked' : c.outcome === 'passed' ? 'passed' : c.outcome === 'problems' ? 'failed' : 'unfinished';
            return {
                studioOutcome: outcome,
                ...(c && typeof c.score === 'number' ? { studioScore: c.score } : {}),
                ...(v.qc ? { studioChecker: v.qc } : {}),
                ...(v.tool ? { studioVersion: v.tool } : {})
            };
        },
        /** The shot whose finished (and read) ZIP this is ('' when none) */
        packageOfZip(file, shots) {
            const p = path.resolve(String(file || '')).toLowerCase();
            const shot = (shots || list().shots).find((x) => x.zip && !x.zip.verifying && path.resolve(path.join(root, 'finished', x.zip.name)).toLowerCase() === p);
            return shot ? shot.package : '';
        },
        guide: (lang) => {
            const p = path.join(app, 'guide', `guide-${lang === 'en' ? 'en' : 'zh'}.html`);
            return isFile(p) ? p : '';
        }
    };
}

/** A program, to its end: { code, stdout } (rejects when it cannot start, times out, or ends with a code not in okCodes) */
/** @param {string} file @param {string[]} args @param {{ cwd?: string, env?: NodeJS.ProcessEnv, timeout?: number, okCodes?: number[] }} [options] */
function runFile(file, args, { cwd = undefined, env = undefined, timeout = 60e3, okCodes = [0] } = {}) {
    return new Promise((resolve, reject) => {
        execFile(file, args, { cwd, env, timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
            const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
            if (err && !okCodes.includes(code)) {
                const e = new StudioError('python', '工具出错了。', 'Studio\'s tool stopped with an error.', `${String(stderr || err.message).slice(-2000)}`);
                return reject(e);
            }
            resolve({ code, stdout, stderr });
        });
    });
}

module.exports = { createStudio, cleanNow, parseJson, same, NAME_RE, REVIEW_RE, StudioError, STEPS, HELPER_TIMEOUTS };
