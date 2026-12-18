'use strict';

// Ybtianke Studio inside the app (MERGE.md): the Blender add-on where shots are fixed and checked, carried by the installer in
// resources/studio/app and set up in Documents\Model3D Studio (jobs, finished, tmp, help, models, app). The app and Studio talk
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
const crypto = require('crypto');
const { spawn: nodeSpawn, execFile } = require('child_process');

const NAME_RE = /^[a-z0-9]+(?:_[a-z0-9]+)*-\d+$/;
/** A read-only review copy (src/main/studio/review.js): jobs/.incoming/review-<12 hex>/<shot>, which Studio lists apart and opens read-only */
const REVIEW_RE = /^review-[0-9a-f]{12}\/[a-z0-9]+(?:_[a-z0-9]+)*-\d+$/;
const VIDEO_TYPES = ['.mp4', '.mov', '.mkv', '.avi', '.m4v'];
const SHA_RE = /^[0-9a-f]{64}$/;
const SCHEMA = 1;
const NUMBERS = { frames: 1, width: 2, height: 2, characters: 0 };
const TEXTS = ['blender', 'qc_version', 'min_tool_version', 'notes'];
const STATUS = { NEW: 'new', WORKING: 'working', PROBLEMS: 'problems', READY: 'ready', BROKEN: 'broken' };
// what Studio's own update replaces (update.py FOLDERS and FILES; recovery.py NAMES): the version before goes to app/previous
const UPDATE_NAMES = ['addon', 'skills', 'scripts', 'sample', 'guide', 'studio.py', 'version.json', 'SOURCES.txt'];
const NOT_SHIPPED = /^(settings|previous)(\/|$)|^\.update-|(^|\/)__pycache__(\/|$)/;
const FOLDERS = ['jobs', 'finished', 'tmp', 'help', 'models'];
const NOW_KEYS = ['package', 'step', 'checking', 'check', 'active', 'at'];
const STEPS = ['choose', 'prepare', 'work', 'check'];
const BLENDER_ARGS = ['--app-template', 'Model3D', '--offline-mode', '--disable-autoexec', '--window-maximized'];
const HELPER = path.join(__dirname, 'studio-helper.py');
// the problem to stand on, asked of Studio in open.json (nowfile.py read_request): a finding id and a frame
const FINDING_RE = /^[a-z0-9_]{1,60}$/;
const CHECK_RE = /^[0-9A-Za-z_-]{1,40}$/;
const MOST_FRAMES = 1_000_000;
const GROUPS = ['you', 'tool', 'eyes', 'video'];   // cards.py GROUPS: the order of the problems on screen
const LEVELS = ['fail', 'warn'];
/** cards.py section(): fix (a failure, or what the tasker can change), look (judged by eye), other (from the video or the tool) */
const sectionOf = (level, group) => (level === 'fail' || group === 'you' ? 0 : group === 'eyes' ? 1 : 2);

class StudioError extends Error {
    constructor(code, zh, en, details = '') {
        super(en || code);
        this.code = code;
        this.zh = zh || en;
        this.en = en;
        this.details = details;
    }
}

/** JSON as Studio writes it (Python): whole numbers too big for JavaScript (file times in nanoseconds) stay exact, as BigInt */
function parseJson(text) {
    return JSON.parse(text.replace(/^\uFEFF/, ''), function (_key, value, context) {
        if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value) && context && /^-?\d+$/.test(context.source)) return BigInt(context.source);
        return value;
    });
}
function readJson(file, fallback = null) {
    try {
        const v = parseJson(fs.readFileSync(file, 'utf8'));
        return v && typeof v === 'object' && !Array.isArray(v) ? v : fallback;
    } catch (_) {
        return fallback;
    }
}
/** Python's == for JSON values (dicts by keys, lists in order; 5 == 5n) */
function same(a, b) {
    if (typeof a === 'bigint' || typeof b === 'bigint') return (typeof a === 'bigint' || typeof a === 'number') && (typeof b === 'bigint' || typeof b === 'number') && BigInt(a) === BigInt(b);
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
}

function writeJsonAtomic(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const part = `${file}.${process.pid}.part`;
    fs.writeFileSync(part, JSON.stringify(value, null, 2));
    fs.renameSync(part, file);
}

function isLink(p) {
    try { return fs.lstatSync(p).isSymbolicLink(); } catch (_) { return false; }
}
/** p when it is under folder and reached through no link (jobs.py inside) */
function inside(folder, p) {
    let at = path.resolve(p);
    const top = path.resolve(folder);
    while (at !== top) {
        const up = path.dirname(at);
        if (up === at || isLink(at)) return null;
        at = up;
    }
    return fs.existsSync(p) ? p : null;
}
const numbers = (text) => (String(text || '').match(/\d+/g) || []).map(Number);
function compareNumbers(a, b) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const d = (a[i] ?? -1) - (b[i] ?? -1);
        if (d) return d;
    }
    return 0;
}

// ---------- One shot, the way Studio reads it (jobs.py Job) ----------

function checkFacts(facts, pkg) {
    const bad = [];
    if (facts.schema !== SCHEMA) bad.push('schema');
    if (facts.package !== pkg) bad.push('package');
    if ('fix' in facts && typeof facts.fix !== 'boolean') bad.push('fix');
    for (const [k, least] of Object.entries(NUMBERS)) {
        if (k in facts && !((typeof facts[k] === 'number' && Number.isInteger(facts[k])) || typeof facts[k] === 'bigint')) bad.push(k);
        else if (k in facts && Number(facts[k]) < least) bad.push(k);
    }
    if ('fps' in facts && !(typeof facts.fps === 'string' && /^[1-9]\d{0,5}(\/[1-9]\d{0,5})?$/.test(facts.fps))) bad.push('fps');
    for (const k of TEXTS) if (k in facts && !(typeof facts[k] === 'string' && facts[k].length <= 20000)) bad.push(k);
    const h = 'sha256' in facts ? facts.sha256 : {};
    if (!h || typeof h !== 'object' || Array.isArray(h) || Object.keys(h).some((k) => k !== 'start' && k !== 'video') || Object.values(h).some((v) => typeof v !== 'string' || !SHA_RE.test(v))) bad.push('sha256');
    return bad;
}

function tooOld(facts, own) {
    const need = facts.min_tool_version;
    if (need && own.tool && compareNumbers(numbers(need), numbers(own.tool)) > 0) {
        return { zh: `这个镜头需要 Ybtianke Studio ${need} 或更新版本，这个工具是 ${own.tool}。`, en: `This shot needs Ybtianke Studio ${need} or newer; this one is ${own.tool}.` };
    }
    const qc = facts.qc_version;
    if (qc && own.qc && compareNumbers(numbers(qc), numbers(own.qc)) !== 0) {
        return { zh: `网站用 QC ${qc} 检查，这个工具里是 QC ${own.qc}，结果会不一样。`, en: `The site checks with QC ${qc}; this Studio has QC ${own.qc}, so the results would differ.` };
    }
    return null;
}

function fileStamp(p) {
    if (!p) return null;
    try {
        const s = fs.statSync(p, { bigint: true });
        return [path.basename(p), Number(s.size), s.mtimeNs];
    } catch (_) {
        return null;
    }
}

/**
 * The problem to start with for the last check of a shot, read from that check's result.json: failures before warnings, then the
 * section (fix, look, other), then the group, as cards.py cards() orders them; its tie-break by the points a part of the score
 * lost is not repeated here (result.json has no scores of parts). The app names this card to Studio (open.json), so the row and
 * where Studio lands always agree. The words are the card's title from addon/model3d_studio/cards.json:
 * { id, level, title: { zh, en } | null, count } or null. Nothing is guessed when the result is not there.
 */
function topProblem(folder, last, cardWords) {
    const check = last && typeof last.check === 'string' && CHECK_RE.test(last.check) ? last.check : '';
    if (!check) return null;
    const file = path.join(folder, 'work', 'checks', check, 'result.json');
    const result = inside(folder, file) ? readJson(file) : null;
    const found = result && Array.isArray(result.findings)
        ? result.findings.filter((f) => f && typeof f === 'object' && typeof f.id === 'string' && FINDING_RE.test(f.id) && LEVELS.includes(f.level)) : [];
    if (!found.length) return null;
    const entry = (id) => {
        const cards = (cardWords && cardWords.cards) || {};
        const e = cards[id] || (cardWords && cardWords.fallback) || null;
        return e ? { ...((cardWords.shared || {})[e.same] || {}), ...e } : null;
    };
    const rank = (f) => {
        const group = (entry(f.id) || {}).group;
        return [LEVELS.indexOf(f.level), sectionOf(f.level, group), Math.max(0, GROUPS.indexOf(group))];
    };
    const first = [...found].sort((a, b) => { const x = rank(a); const y = rank(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; })[0];
    const title = (entry(first.id) || {}).title;
    return {
        id: first.id,
        level: first.level,
        title: Array.isArray(title) && typeof title[0] === 'string' && typeof title[1] === 'string' ? { zh: title[0], en: title[1] } : null,
        count: found.length
    };
}

function readJob(root, folder, own, shaCache, cardWords = null) {
    const pkg = path.basename(folder);
    const work = path.join(folder, 'work');
    const blend = path.join(work, `${pkg}.blend`);
    const job = { package: pkg, folder, problem: null, facts: {} };
    const factsFile = path.join(folder, 'job.json');
    if (fs.existsSync(factsFile)) {
        const facts = inside(folder, factsFile) ? readJson(factsFile) : null;
        const bad = facts === null ? ['JSON'] : checkFacts(facts, pkg);
        if (bad.length) job.problem = { zh: '任务说明 job.json 有误，请向分发人员重新要一份。', en: 'job.json is damaged. Ask your coordinator for a new copy.', details: bad.join(', ') };
        else { job.facts = facts; job.problem = tooOld(facts, own); }
    }
    const one = (dir, types, first) => {
        if (!inside(folder, dir)) return null;
        let files = [];
        try { files = fs.readdirSync(dir).sort().map((n) => path.join(dir, n)).filter((p) => types.includes(path.extname(p).toLowerCase()) && !isLink(p) && fs.statSync(p).isFile()); } catch (_) { files = []; }
        return files.find((p) => path.parse(p).name === first) || (files.length === 1 ? files[0] : null);
    };
    const video = one(path.join(folder, 'target'), VIDEO_TYPES, 'original');
    const start = inside(folder, path.join(folder, 'start.blend')) || one(path.join(folder, 'model_3d'), ['.blend'], pkg);
    if (!job.problem && !video) job.problem = { zh: '缺少原片（target 文件夹）。', en: 'The original video (target folder) is missing.' };
    else if (!job.problem && !start) job.problem = { zh: '缺少起始工程 start.blend。', en: 'The starter file start.blend is missing.' };
    const fix = Boolean(job.facts.fix) || isDir(path.join(folder, 'review'));
    const state = readJson(path.join(work, 'state.json'), {});
    const stamp = () => ({ scene: fileStamp(blend), video: fileStamp(video), links: state.links || {}, qc: own.qc ?? null, repair: fix, installation: own.installation ?? null });

    let status;
    if (job.problem) status = STATUS.BROKEN;
    else if (!isFile(blend)) status = STATUS.NEW;
    else if (state.running || fs.existsSync(path.join(work, 'publishing.json'))) status = STATUS.WORKING;
    else {
        const last = state.last || {};
        status = STATUS.WORKING;
        if (last.stamp && same(last.stamp, stamp())) {
            if (last.outcome === 'passed') status = STATUS.READY;
            else if (last.outcome === 'problems') status = STATUS.PROBLEMS;
        }
    }
    const last = state.last || {};
    // upload.finished_zip: the ZIP of the last passed check, still whole in finished/
    let zip = null;
    if (status === STATUS.READY && last.zip_sha256 && last.zip && last.zip === `${pkg}${fix ? '-repair' : ''}.zip`) {
        const p = path.join(root, 'finished', last.zip);
        try {
            const s = fs.statSync(p, { bigint: true });
            if (!isLink(p) && s.isFile() && Number(s.size) === Number(last.zip_bytes)) {
                const key = `${p}|${s.size}|${s.mtimeNs}`;
                let sha = shaCache.get(key);
                if (!sha) { sha = sha256File(p); shaCache.set(key, sha); }
                if (sha === last.zip_sha256) zip = { path: p, name: last.zip, size: Number(s.size), stamp: [Number(s.size), s.mtimeNs] };
            }
        } catch (_) { zip = null; }
    }
    const mark = state.uploaded || {};
    const handedIn = zip && mark.zip === zip.name && same(mark.stamp, zip.stamp) ? { at: String(mark.at || ''), to: String(mark.to || '') } : null;
    const site = readJson(path.join(work, 'site.json'));
    return {
        top: status === STATUS.PROBLEMS ? topProblem(folder, last, cardWords) : null,
        package: pkg,
        fix,
        // Studio shows a passed shot whose ZIP is gone as still in work (studio.py show_jobs)
        status: status === STATUS.READY && !zip ? STATUS.WORKING : status,
        problem: job.problem ? { zh: job.problem.zh, en: job.problem.en } : null,
        notes: typeof job.facts.notes === 'string' ? job.facts.notes.slice(0, 2000) : '',
        check: last.outcome ? { outcome: String(last.outcome), score: typeof last.score === 'number' ? last.score : null } : null,
        zip: zip ? { name: zip.name, size: zip.size } : null,
        handedIn,
        site: site && typeof site.taskId === 'string' ? {
            taskId: site.taskId, org: String(site.org || ''), code: String(site.code || ''), downloadedAt: String(site.downloadedAt || ''),
            // the site's version of the upload it came from (review.js: "is there a newer upload?"), and whether it is a fix
            version: String(site.version || ''), mode: site.mode === 'fix' ? 'fix' : ''
        } : null
    };
}

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } };
function sha256File(p) {
    const h = crypto.createHash('sha256');
    const fd = fs.openSync(p, 'r');
    try {
        const buf = Buffer.allocUnsafe(1 << 20);
        let n;
        while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
    } finally {
        fs.closeSync(fd);
    }
    return h.digest('hex');
}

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
 * root: Documents\Model3D Studio; source: the Studio app folder the installer carries (resources/studio/app), '' when this
 * build has none; spawn / run: child processes (tests pass stubs); onChange(kind): the shots or now.json changed
 */
function createStudio({ root, source = '', spawn = nodeSpawn, run = runFile, onChange = () => {}, onExit = () => {}, keep = {}, window = {} }) {
    const app = path.join(root, 'app');
    const settings = path.join(app, 'settings');
    const shaCache = new Map();
    let child = null;
    let installing = null;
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
            running: running(), python: Boolean(python())
        };
    }

    // ---------- Setting up the folder ----------

    /** The folders, and app/ from the installer when its version.json differs (settings kept, the old version to app/previous) */
    function setup(progress = () => {}) {
        // an unwritable folder is an error answer (shown, the rest of the app still starts), never a throw at startup
        try { return setupNow(progress); } catch (e) { return Promise.reject(e); }
    }
    function setupNow(progress) {
        for (const d of FOLDERS) fs.mkdirSync(path.join(root, d), { recursive: true });
        fs.mkdirSync(settings, { recursive: true });
        const want = sourceVersion();
        if (!want) return Promise.resolve({ changed: false, missing: !isFile(path.join(app, 'version.json')) });
        let have = '';
        try { have = fs.readFileSync(path.join(app, 'version.json'), 'utf8'); } catch (_) { have = ''; }
        if (have === want) return Promise.resolve({ changed: false });
        if (running()) return Promise.reject(new StudioError('studio-open', '请先关闭 Ybtianke Studio，再重新打开本应用以完成更新。', 'Close Ybtianke Studio, then open the app again to finish its update.'));
        installing ||= install(have ? safeParse(have) || {} : null, safeParse(want) || {}, progress).finally(() => { installing = null; });
        return installing;
    }

    async function install(had, wants, progress) {
        const entries = fs.readdirSync(source).filter((n) => !NOT_SHIPPED.test(n));
        let files = 0;
        const filter = (src) => {
            const rel = path.relative(source, src).split(path.sep).join('/');
            if (rel && NOT_SHIPPED.test(rel)) return false;
            files += 1;
            if (files % 200 === 0) progress(files);
            return true;
        };
        const copy = async (name, to) => {
            await fsp.rm(to, { recursive: true, force: true });
            await fsp.cp(path.join(source, name), to, { recursive: true, filter, errorOnExist: false, force: true, preserveTimestamps: true });
        };
        // 1. what an update never brings (Blender, FFmpeg, recover.py …): only when it is missing or another version
        const bigSame = (name) => had && ((name === 'blender' && had.blender === wants.blender) || (name === 'ffmpeg' && had.ffmpeg === wants.ffmpeg && had.ffmpeg_build === wants.ffmpeg_build));
        for (const name of entries.filter((n) => !UPDATE_NAMES.includes(n))) {
            if (bigSame(name) && fs.existsSync(path.join(app, name))) continue;
            await copy(name, path.join(app, name));
        }
        // 2. the parts Studio's own update replaces, swapped the way it swaps them (update.py _replace, with its journal, so
        // Studio's recover.py can finish or undo a swap that was cut off); version.json comes last
        const staging = path.join(app, '.update-new');
        await fsp.rm(staging, { recursive: true, force: true });
        for (const name of UPDATE_NAMES) if (entries.includes(name)) await copy(name, path.join(staging, name));
        if (!had) {
            for (const name of UPDATE_NAMES) {
                if (!fs.existsSync(path.join(staging, name))) continue;
                await fsp.rm(path.join(app, name), { recursive: true, force: true });
                fs.renameSync(path.join(staging, name), path.join(app, name));
            }
            await fsp.rm(staging, { recursive: true, force: true });
        } else {
            swap(staging);
        }
        progress(files);
        return { changed: true, from: had ? String(had.tool || '') : '', to: String(wants.tool || '') };
    }

    /** update.py _replace: old parts → .update-old → previous, new parts in; every rename in .update-journal first */
    function swap(staging) {
        const journal = path.join(app, '.update-journal');
        const undo = path.join(app, '.update-old');
        const previous = path.join(app, 'previous');
        const spare = path.join(app, '.update-spare');
        if (fs.existsSync(journal) || fs.existsSync(undo) || fs.existsSync(spare)) {
            throw new StudioError('interrupted', '检测到中断的更新。请先打开一次 Ybtianke Studio。', 'An interrupted Studio update needs recovery: open Ybtianke Studio once first.');
        }
        const moved = [];
        const record = (committed = false) => {
            const part = `${journal}.part`;
            fs.writeFileSync(part, JSON.stringify({ moves: moved, committed }));
            fs.renameSync(part, journal);
        };
        const rel = (p) => path.relative(app, p).split(path.sep).join('/');
        const move = (from, to) => {
            if (!fs.existsSync(from)) return;
            moved.push([rel(from), rel(to)]);
            record();
            fs.renameSync(from, to);
        };
        try {
            record();
            fs.mkdirSync(undo);
            for (const n of UPDATE_NAMES) move(path.join(app, n), path.join(undo, n));
            for (const n of UPDATE_NAMES) move(path.join(staging, n), path.join(app, n));
            move(previous, spare);
            move(undo, previous);
            record(true);
        } catch (err) {
            // back, in reverse order, as recovery.py does
            for (const [a, b] of [...moved].reverse()) {
                try { if (fs.existsSync(path.join(app, b)) && !fs.existsSync(path.join(app, a))) fs.renameSync(path.join(app, b), path.join(app, a)); } catch (_) { /* recover.py at Studio's start */ }
            }
            try { if (fs.readdirSync(undo).length === 0) fs.rmdirSync(undo); } catch (_) { /* gone */ }
            try { fs.rmSync(journal, { force: true }); } catch (_) { /* kept for recover.py */ }
            throw new StudioError('swap', 'Studio 更新没有完成，原来的版本保留着。请关闭 Ybtianke Studio 后重新打开本应用。', 'The Studio update did not finish; the version before is kept. Close Ybtianke Studio and open the app again.', String(err.message || err));
        }
        fs.rmSync(spare, { recursive: true, force: true });
        fs.rmSync(staging, { recursive: true, force: true });
        fs.rmSync(journal, { force: true });
    }

    // ---------- The shots ----------

    /** The shots in jobs/, as Studio sees them; ZIPs not unpacked yet are listed apart (Studio unpacks them when it lists) */
    function list() {
        const jobs = path.join(root, 'jobs');
        let names = [];
        try { names = fs.readdirSync(jobs).sort(); } catch (_) { names = []; }
        const v = own();
        const shots = names.filter((n) => NAME_RE.test(n) && !isLink(path.join(jobs, n)) && isDir(path.join(jobs, n)))
            .map((n) => readJob(root, path.join(jobs, n), v, shaCache, cardWords()));
        const done = readJson(path.join(jobs, '.unpacked.json'), {});
        const zips = names.filter((n) => /\.zip$/i.test(n) && isFile(path.join(jobs, n))).filter((n) => {
            const s = fs.statSync(path.join(jobs, n), { bigint: true });
            return !same(done[n], [Number(s.size), s.mtimeNs]);
        });
        if (shaCache.size > 500) shaCache.clear();
        // why a ZIP could not be unpacked, while it is the same file (a new copy is tried again)
        const zipErrors = {};
        for (const n of zips) {
            const e = unpackErrors.get(n);
            const s = fs.statSync(path.join(jobs, n), { bigint: true });
            if (e && same(e.stamp, [Number(s.size), s.mtimeNs])) zipErrors[n] = { zh: e.zh, en: e.en };
        }
        return { shots, zips, zipErrors, finished: path.join(root, 'finished'), jobs };
    }

    /**
     * Unpack the ZIPs waiting in jobs/ with Studio's own rules (never while Studio is open: it unpacks them itself),
     * keeping why one could not be used so the list can say it instead of "waiting"
     */
    const unpackErrors = new Map();
    let unpacking = null;
    let lock = Promise.resolve();
    /** Work on jobs/ one at a time: Studio's unpack takes every ZIP there, so two at once would each see the other's shot as new */
    function exclusive(work) {
        const run = lock.then(work, work);
        lock = run.catch(() => {});
        return run;
    }
    /** Studio's unpack, now: the helper's whole answer, with errors for every ZIP it could not take. Call it inside exclusive() */
    async function unpackNow() {
        const jobs = path.join(root, 'jobs');
        const stamps = {};
        for (const n of list().zips) {
            try {
                const s = fs.statSync(path.join(jobs, n), { bigint: true });
                stamps[n] = [Number(s.size), s.mtimeNs];
            } catch (_) { /* taken away meanwhile */ }
        }
        const r = await helper('unpack');
        const errors = r.ok ? r.errors || [] : Object.keys(stamps).map((zip) => ({ zip, ...r }));
        for (const n of Object.keys(stamps)) unpackErrors.delete(n);
        for (const e of errors) if (e.zip && stamps[e.zip]) unpackErrors.set(e.zip, { zh: e.zh, en: e.en, stamp: stamps[e.zip] });
        return { ...r, errors };
    }
    function unpack() {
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
        const out = { added: [], there: [], skipped: [], errors: [] };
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
                if (fs.existsSync(target) && fs.statSync(target).size === fs.statSync(p).size && sha256File(target) === sha256File(p)) { out.there.push(name); continue; }
                const part = `${target}.part`;
                await fsp.copyFile(p, part);
                fs.renameSync(part, target);
                out.added.push(name);
                zips += 1;
            }
        }
        if (zips) out.errors = await unpack();
        onChange('shots');
        return out;
    }

    // ---------- Studio's own Python ----------

    /** studio-helper.py with Studio's Python: one line of JSON back */
    async function helper(command, ...args) {
        const py = python();
        if (!py) throw new StudioError('no-studio', '没有安装 Ybtianke Studio。', 'Ybtianke Studio is not installed.');
        const code = fs.readFileSync(HELPER, 'utf8');
        const { stdout } = await run(py, ['-I', '-s', '-c', code, root, command, ...args], { cwd: root, env: pyEnv(), timeout: 30 * 60e3 });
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

    /** The problem Studio shows first for a shot's last check, or null (see topProblem) */
    function problemOf(pkg) {
        const folder = path.join(root, 'jobs', String(pkg || ''));
        if (!NAME_RE.test(String(pkg || '')) || !isDir(folder) || isLink(folder)) return null;
        return readJob(root, folder, own(), shaCache, cardWords()).top;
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

    // ---------- What Studio writes: now.json, the shots, the finished ZIPs ----------

    function readNow() {
        const v = readJson(path.join(settings, 'now.json'));
        return v ? cleanNow(v) : null;
    }

    /** Watch now.json (and jobs/, finished/ for the list); fs.watch with a slow poll behind it, since watches can miss */
    let watchTimers = { now: null, shots: null };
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
        for (const [dir, fn] of [[settings, (_e, f) => { if (!f || String(f).startsWith('now.json')) look(); }], [path.join(root, 'jobs'), shots], [path.join(root, 'finished'), shots]]) {
            try { fs.mkdirSync(dir, { recursive: true }); watchers.push(fs.watch(dir, { persistent: false }, fn)); } catch (_) { /* the poll below */ }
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
        watchTimers = { now: null, shots: null };
    }

    return {
        root, app, settings, state, setup, list, listFresh, unpack, unpackNow, exclusive, add, siteOf, setSite, open, running, readNow, watch, stopWatching, helper, studioPy,
        finishedZip(pkg) {
            const shot = list().shots.find((s) => s.package === pkg);
            return shot && shot.zip ? path.join(root, 'finished', shot.zip.name) : '';
        },
        /**
         * What Studio's last check of a shot said, as the site's upload fields: studioScore, studioOutcome (passed | failed |
         * unfinished | unchecked), studioChecker (Studio's QC version), studioVersion (Studio's own version). {} for no shot
         */
        checkFields(pkg) {
            const shot = pkg ? list().shots.find((s) => s.package === pkg) : null;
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
        /** The shot whose finished ZIP this is ('' when none) */
        packageOfZip(file) {
            const p = path.resolve(String(file || '')).toLowerCase();
            const shot = list().shots.find((x) => x.zip && path.resolve(path.join(root, 'finished', x.zip.name)).toLowerCase() === p);
            return shot ? shot.package : '';
        },
        guide: (lang) => {
            const p = path.join(app, 'guide', `guide-${lang === 'en' ? 'en' : 'zh'}.html`);
            return isFile(p) ? p : '';
        }
    };
}

const safeParse = (t) => { try { return JSON.parse(t); } catch (_) { return null; } };

/** A program, to its end: { code, stdout } (rejects when it cannot start, times out, or ends with a code not in okCodes) */
function runFile(file, args, { cwd, env, timeout = 60e3, okCodes = [0] } = {}) {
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

module.exports = { createStudio, cleanNow, parseJson, same, NAME_RE, REVIEW_RE, StudioError, STEPS };
