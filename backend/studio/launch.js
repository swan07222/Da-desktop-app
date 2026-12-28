'use strict';

// Studio's Blender as a process: opening it (on a shot), whether it is still open (also one started by an app that has quit
// since), what it says of itself while it runs, and ending one that stopped responding. studio.js puts it together.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { NAME_RE } = require('../shared/shots');
const { StudioError, noStudio, noShot } = require('./errors');
const { readJson, writeJsonAtomic } = require('./files');

/** Studio's heartbeat older than this: Blender is not responding (it writes every ~3 s, a long render step can pause it) */
const LIVE_STALE_MS = 45_000;

/** A read-only review copy (backend/studio/review.js): jobs/.incoming/review-<12 hex>/<shot>, which Studio lists apart and opens read-only */
const REVIEW_RE = /^review-[0-9a-f]{12}\/[a-z0-9]+(?:_[a-z0-9]+)*-\d+$/;
const BLENDER_ARGS = ['--app-template', 'Model3D', '--offline-mode', '--disable-autoexec', '--window-maximized'];
const FINDING_RE = /^[a-z0-9_]{1,60}$/;
const MOST_FRAMES = 1_000_000;

/**
 * root: Studio's folder; installing(): the set-up under way (or null); installed(): Studio is there to open; blender(): the
 * blender.exe to run ('' when none); python(), pyEnv(), run: Studio's Python; problemOf(pkg): the shot's first problem;
 * closed(): after Blender ended; keep, spawn, window, lang, onChange, onExit: as createStudio's
 */
function createLauncher({ root, installing, installed, blender, python, pyEnv, run, spawn, problemOf, closed, keep, window, lang = () => '', onChange, onExit }) {
    const app = path.join(root, 'app');
    const settings = path.join(app, 'settings');
    let child = null;

    /** The Blender this app started, while it runs */
    const own = () => (child && child.exitCode === null && !child.killed ? child : null);
    const keptPid = () => Number(keep.get ? keep.get('studioPid', 0) : 0) || 0;

    /** The Blender a file of Studio names. A file from before Windows started names a process of that time: not looked at */
    function namedPid(file) {
        try {
            if (fs.statSync(file).mtimeMs < Date.now() - os.uptime() * 1000 - 60_000) return 0;
        } catch (_) { return 0; }
        const p = Number((readJson(file) || {}).pid);
        return Number.isInteger(p) && p > 0 ? p : 0;
    }
    function isOpen(p) {
        if (!p) return false;
        try { process.kill(p, 0); } catch (_) { return false; }
        return keep.isBlender ? keep.isBlender(p) : true;
    }

    /**
     * Blender's process id while Studio is open, else 0: the one place that says so. It may have been started by this app
     * (also one that has quit since), by Studio's own window (app/settings/blender-pid.json), or by hand, when only its
     * heartbeat (tmp/studio-status.json) names it. Studio's window looks at the same files (Da-ybstudio app/studio/running.js)
     */
    function pid() {
        const c = own();
        if (c) return c.pid || 0;
        const kept = keptPid();
        if (isOpen(kept)) return kept;
        if (kept && keep.set) {
            // a Studio the app found open when it started has closed: no 'exit' event tells that one
            keep.set('studioPid', 0);
            setImmediate(closed);
        }
        for (const file of [path.join(settings, 'blender-pid.json'), path.join(root, 'tmp', 'studio-status.json')]) {
            const p = namedPid(file);
            if (p !== kept && isOpen(p)) return p;
        }
        return 0;
    }
    const running = () => Boolean(own() || pid());

    /**
     * A process has the number Studio's Blender had, and Windows has not said yet what it is: another program may have got that
     * number since. running() says yes meanwhile (no second Blender, no shot touched), but nobody is told that Studio is open
     */
    function unsure() {
        const known = /** @type {any} */ (keep.isBlender || {}).known;
        if (own() || !known) return false;
        const p = pid();
        return p > 0 && !known(p);
    }

    /**
     * What the open Studio says of itself (tmp/studio-status.json, written every few seconds while Blender runs: studio.py
     * heartbeat): a long task and how far it is, and stale: true when it stopped writing (Blender not responding). null when
     * Studio is closed or is a version that does not write it.
     */
    function live() {
        const p = pid();
        if (!p || unsure()) return null;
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
    async function forceClose() {
        const p = pid();
        if (!p) return false;
        // a process number read from a file: only ever a blender.exe, asked of Windows now
        const sure = /** @type {any} */ (keep.isBlender || {}).sure;
        if (!own() && sure && !await sure(p)) return false;
        try { process.kill(p); } catch (_) { return false; }
        onChange('state');
        return true;
    }

    /**
     * Open Studio; with a shot, Studio opens that shot (app/settings/open.json; also when it is open already). A review key
     * (REVIEW_RE) opens that review copy read-only. at: where in the shot to stand, only for a real shot: { problem: true } (the first
     * problem of its last check, from its result.json) or { card: finding id, frame: number }; Studio decides what it can do
     */
    async function open(pkg = '', at = null) {
        if (pkg && !NAME_RE.test(pkg) && !REVIEW_RE.test(pkg) && pkg !== 'practice') throw noShot();
        const setup = installing();
        if (setup) await setup;
        if (!installed()) throw noStudio();
        if (!blender()) throw new StudioError('no-blender', '没有找到 Blender。请安装 Blender 后再试。', 'Blender was not found. Install Blender and try again.');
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
        if (lang()) env.MODEL3D_APP_LANG = lang(); // Studio speaks the app's language, unless another one was chosen in Studio
        // detached: Windows would end Blender together with the app (quit, updated, crashed or uninstalled), and the unsaved work in
        // it. The next start of the app finds it again by its number (pid)
        const c = spawn(blender(), BLENDER_ARGS, { cwd: root, env, stdio: 'ignore', windowsHide: false, detached: true });
        c.unref();
        child = c;
        if (keep.set && c.pid) keep.set('studioPid', c.pid);
        c.on('error', () => { if (child === c) child = null; onExit({ error: true }); });
        c.on('exit', (code) => {
            if (child === c) child = null;
            if (keep.set) keep.set('studioPid', 0);
            onExit({ code });
            onChange('shots');
            closed();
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

    return { running, unsure, pid, live, forceClose, open };
}

module.exports = { createLauncher };
