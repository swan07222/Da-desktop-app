'use strict';

// Ybtianke Studio as the app sees it (MERGE.md): the Blender add-on where shots are fixed and checked. It has its own installer;
// its app folder (resources/studio/app there) is set up in Documents\Ybtianke Studio (jobs, finished, tmp, help, models, app). The
// app and Studio talk through files only: the shots in jobs/ (and jobs/<package>/work/site.json for shots from the website), app/settings/open.json
// (the app asks Studio to open a shot), app/settings/now.json (what the tasker is doing, written by Studio), the job state files
// and the finished ZIPs. No server, no port.
//
// The shot list mirrors Studio's own rules (addon/model3d_studio/jobs.py Job.status, upload.py finished_zip / uploaded) by
// reading the same files; what changes them (unpacking ZIPs, hand-in to USB, the upload mark) is done by Studio's own Python
// modules (studio-helper.py, studio.py), never by a copy of that logic. Kept apart from Electron so it can be tested.

const fs = require('fs');
const path = require('path');
const { spawn: nodeSpawn } = require('child_process');
const { isFile } = require('../shared/fsutil');
const { StudioError } = require('./errors');
const { parseJson, readJson, safeParse, same } = require('./files');
const { cleanNow, createNowWatch } = require('./now');
const { createStudioPython, runFile } = require('./python');
const { recoverRepairs } = require('./repairs');
const { install, installPlan, installed, relink } = require('./install');
const { findBlender } = require('./blender');
const { createShotList } = require('./shotlist');
const { createLauncher } = require('./launch');

const FOLDERS = ['jobs', 'finished', 'tmp', 'help', 'models'];

/**
 * root: Documents\Ybtianke Studio; source: the Studio app folder inside the installed Ybtianke Studio (it may not be there);
 * program: is Ybtianke Studio installed (a folder an older app set up counts without it); whole: its installer is done (while
 * it copies, half a Studio is there); exe: its program file; spawn / run: child processes (tests pass stubs); onChange(kind): the shots or now.json changed;
 * lang(): the app's language, for Studio
 * @param {{root: string, source?: string, exe?: string, spawn?: typeof nodeSpawn, run?: typeof runFile,
 *   program?: () => boolean, whole?: () => boolean, onChange?: (kind: string) => void, onExit?: (result: {code?: number | null, error?: boolean}) => void,
 *   keep?: {get?: (key: string, fallback: number) => unknown, set?: (key: string, pid: number) => void, isBlender?: (pid: number) => boolean},
 *   window?: {id?: string, exe?: string, name?: string}, lang?: () => string, log?: (event: unknown) => void}} options
 */
function createStudio({ root, source = '', exe = '', program = () => true, whole = () => true, spawn = nodeSpawn, run = runFile, onChange = () => {}, onExit = () => {}, keep = {}, window = {}, lang = () => '', log = () => {} }) {
    const app = path.join(root, 'app');
    const settings = path.join(app, 'settings');
    const { python, pyEnv, helper, helperWith, studioPy } = createStudioPython({ root, run });
    const { readNow, watch, stopWatching } = createNowWatch({ root, onChange, log });
    let installing = null;
    let relinked = false;

    const own = () => {
        const v = readJson(path.join(app, 'version.json'), {});
        let installation = null;
        try { installation = fs.readFileSync(path.join(settings, 'installation'), 'ascii').trim() || null; } catch (_) { installation = null; }
        return { tool: v.tool ? String(v.tool) : '', qc: v.qc !== undefined ? String(v.qc) : null, blender: v.blender ? String(v.blender) : '', installation };
    };
    const ownBlender = () => isFile(path.join(app, 'blender', 'blender.exe'));
    const blender = () => findBlender(app);
    const sourceVersion = () => (source && isFile(path.join(source, 'version.json')) ? fs.readFileSync(path.join(source, 'version.json'), 'utf8') : '');

    /** Studio's parts are in the folder, and they bring Blender or an installed Ybtianke Studio does */
    const usable = () => isFile(path.join(app, 'version.json')) && (ownBlender() || program());

    /** Is Studio there to use (installed in the folder, or about to be)? */
    function state() {
        const tool = isFile(path.join(app, 'version.json'));
        const found = Boolean(blender());
        const v = own();
        const bundled = sourceVersion();
        return {
            root, installed: found && usable(), blender: !tool || found, version: v.tool, installing: Boolean(installing), bundled: Boolean(bundled),
            bundledVersion: bundled ? String((safeParse(bundled) || {}).tool || '') : '',
            running: running(), python: Boolean(python()), live: live()
        };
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
        if (!want || !whole()) return Promise.resolve({ changed: false, missing: !isFile(path.join(app, 'version.json')) });
        const { have, wants, plan } = planNow(want);
        if (!plan) {
            // an older set-up's full copy of Blender and FFmpeg: linked to the installer's, once, while Studio is closed
            if (!running() && !relinked) {
                relinked = true;
                relink(source, app).then((r) => { if (r.linked) log(`studio: ${r.linked} files of Blender and FFmpeg now stored once (${Math.round(r.bytes / 1048576)} MB)`); }).catch(() => {});
            }
            return Promise.resolve({ changed: false });
        }
        if (running()) return Promise.reject(new StudioError('studio-open', '请关闭 Ybtianke Studio，它的更新才能完成。', 'Close Ybtianke Studio so its update can finish.'));
        // Studio's own swap (update._replace) with the installer's add-on, which knows the parts it brings
        const swap = (staging) => helperWith('swap', [staging], { addon: path.join(source, 'addon') });
        installing ||= install({ source, app, had: have, wants, plan, progress, swap }).finally(() => { installing = null; });
        return installing;
    }

    /** want: the installed program's version.json (its text) → what is there, what it brings, and what of that to put in (null: nothing) */
    function planNow(want) {
        const wants = safeParse(want) || {};
        const { have, big, stay } = installed(app);
        let plan = installPlan(have, wants, big, stay);
        if (!plan && !blender() && source && isFile(path.join(source, 'blender', 'blender.exe'))) plan = { parts: false, blender: true, ffmpeg: false };
        return { have, wants, plan };
    }
    /** Would setup() put something in now? */
    function setupDue() {
        const want = sourceVersion();
        return Boolean(want && whole() && planNow(want).plan);
    }
    /** Studio on this PC in one line: another one when the program, Blender or the folder's parts are installed, updated or removed */
    const mark = () => JSON.stringify([sourceVersion(), program(), whole(), blender(), own().tool]);

    /**
     * Open Studio's own program (its window comes to the front when it is open already) → true, or false when it is not
     * installed. It looks for its own updates, and installs one when it is closed
     */
    function openProgram() {
        if (!exe || !isFile(exe)) return Promise.resolve(false);
        /** @type {NodeJS.ProcessEnv} */
        const env = {};
        for (const [k, v] of Object.entries(process.env)) if (!/^(ELECTRON_|NODE_)/i.test(k)) env[k] = v;
        return new Promise((resolve, reject) => {
            const c = spawn(exe, [], { cwd: path.dirname(exe), env, detached: true, stdio: 'ignore' });
            c.once('error', (e) => reject(new StudioError('open-failed', 'Ybtianke Studio 没有打开。请从“开始”菜单打开它。', 'Ybtianke Studio did not open. Open it from the Start menu.', String(e && e.message || e))));
            c.once('spawn', () => { c.unref(); resolve(true); });
        });
    }

    // ---------- The shots and Blender ----------

    // The shot list (shotlist.js) and Blender as a process (launch.js) need each other: the closures are only called later
    const shots = createShotList({ root, source, own, running: () => running(), python, helper, onChange, log });
    const { running, unsure, pid, live, forceClose, open } = createLauncher({
        root, installing: () => installing, installed: usable, blender, python, pyEnv, run, spawn, keep, window, lang, onChange, onExit,
        problemOf: shots.problemOf,
        closed: () => { shots.applyMarks().catch(() => {}); }
    });

    const guide = (lang) => {
        const p = path.join(app, 'guide', `guide-${lang === 'en' ? 'en' : 'zh'}.html`);
        return isFile(p) ? p : '';
    };
    const { problemOf: _, ...shotCalls } = shots;
    return {
        root, app, settings, state, setup, setupDue, mark, openProgram, open, running, unsure, pid, live, readNow, watch, stopWatching,
        helper, studioPy, forceClose, guide,
        ...shotCalls
    };
}

module.exports = { createStudio, cleanNow, parseJson, same };
