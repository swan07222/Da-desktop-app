'use strict';

// A task's latest Blender work from the website, into Ybtianke Studio (channel studio.review), for any signed-in role:
//   - mode 'review': a read-only copy. It goes to jobs/.incoming/review-<12 hex of org/task>/<shot>, the folder Studio already
//     lists apart from the shots and opens read-only ("Inspect", desk.peek): it can never be taken for the tasker's own shot,
//     and the next review of the same task replaces it. Studio opens it through app/settings/open.json { package:
//     'review-…/<shot>' } (flow.py _take_open_request).
//   - mode 'fix': a working shot in jobs/<shot>, linked to the task by work/site.json (as work.toStudio links it) with the review
//     desk it came from, so Studio opens it editable and "Upload from Studio" sends the fixed work back to that desk
//     (work/workflow.js). A shot already in Studio is opened as it is; it is downloaded again only when the site has a newer
//     upload and the local copy holds no work of its own.
// Never through an address that claims the shot (/download, /package of the workbench): only the result addresses, which
// leave the claim alone. Addresses are tried with HEAD (a GET only where HEAD is not answered), the files come as transfers
// (progress, Stop; an update waits for them), and everything is unpacked in tmp/ first: a shot in jobs/ is replaced only
// once its new copy is complete, inside Studio's exclusive queue (never while Studio's own unpack works on jobs/). Kept apart from Electron so it can be tested with a stub API and a stub Studio (test/review.test.js).

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { ApiError } = require('../net/api');
const { isFile } = require('../shared/fsutil');
const { said } = require('../shared/helpers');
const { validId, sitePath } = require('../shared/rules');
const { NAME_RE: SHOT_RE } = require('../shared/shots');

const MODES = ['review', 'fix'];
const VIDEO_TYPES = ['.mp4', '.mov', '.mkv', '.avi', '.m4v'];
/** A project id at the front of a task id (the site names shots <project id>-<code>) */
const PROJECT_OF = /^(p-\d{8}-[0-9a-f]{6,16})-[^/]+$/;
/** Answers that mean "not through this address, try the next" */
const NEXT = new Set([400, 403, 404, 409, 410]);
/** Answers to HEAD that mean "this address does not do HEAD": asked again with GET */
const NO_HEAD = new Set([405, 501]);
/** The review desk an address belongs to; '' for the workbench's and the project pages' */
const deskOf = (p) => (/^\/team\/review\//.test(p) ? 'team' : /^\/reviewer\//.test(p) ? 'reviewer' : '');
const SHA_RE = /^[0-9a-f]{64}$/i;

const hasVideo = (folder) => { try { return fs.readdirSync(path.join(folder, 'target')).some((n) => VIDEO_TYPES.includes(path.extname(n).toLowerCase())); } catch (_) { return false; } };
const blendIn = (folder) => {
    if (isFile(path.join(folder, 'start.blend'))) return true;
    try { return fs.readdirSync(path.join(folder, 'model_3d')).some((n) => /\.blend$/i.test(n)); } catch (_) { return false; }
};

/**
 * api: backend/net/api.js; studio: backend/studio/studio.js; root: Studio's folder (Documents\Ybtianke Studio); download: files.js
 * download (tests pass a stub); track(name, work, signal): runs work(signal, onProgress) → file as a
 * transfer the window shows (transfers/track.js; without one the download just runs)
 */
function createReview({ api, studio, root, download, track = (_name, work, signal) => work(signal, () => {}) }) {
    const jobs = path.join(root, 'jobs');
    /** Work on jobs/ one at a time with Studio's unpack (studio.exclusive) */
    const exclusive = (work) => (typeof studio.exclusive === 'function' ? studio.exclusive(work) : work());

    /** The addresses the latest upload of a task may come from, first the one the window named */
    async function candidates({ org, taskId, url }) {
        const out = [];
        if (url) out.push(url);
        const o = encodeURIComponent(org);
        const t = encodeURIComponent(taskId);
        // the shot's owner and admins (workbench; no claim). Someone with no work group (an admin, a project reviewer) has none
        if (org) out.push(`/${o}/work/tasks/${t}/result`);
        // admins: the project's review
        let project = (PROJECT_OF.exec(taskId) || [])[1] || '';
        if (!project && org) {
            try { project = String((await api.get(`/${o}/work/tasks/${t}/row`)).projectId || ''); } catch (_) { project = ''; }
        }
        if (validId(project)) out.push(`/dispatch/projects/${encodeURIComponent(project)}/tasks/${t}/result`);
        // the project's reviewers (never claims the shot)
        out.push(`/reviewer/tasks/${t}/package`);
        // team leaders and their reviewers: the team's latest upload, during team review and after it
        out.push(`/team/review/tasks/${t}/package`);
        // whoever fixes a shot somebody gave up: the rejected upload
        if (org) out.push(`/${o}/work/tasks/${t}/repair-download`);
        return [...new Set(out)];
    }

    /**
     * The first address that answers with the file: { path, version, name, sha } (the body is not read: download() fetches it).
     * version: what tells one upload from the next (ETag, else time, size and name); sha: the file's SHA-256 when the site says it
     */
    async function find(input) {
        let last = null;
        for (const p of await candidates(input)) {
            let r;
            try {
                r = await api.authed(p, { method: 'HEAD', headers: { Accept: '*/*' }, timeoutMs: 60_000 });
                // no HEAD there: a GET, of which only the headers are read
                if (NO_HEAD.has(r.status)) r = await api.authed(p, { headers: { Accept: '*/*' }, timeoutMs: 60_000 });
            } catch (e) {
                if (e instanceof ApiError && e.status === 0) throw e;
                last = e;
                continue;
            }
            try { await r.body?.cancel(); } catch (_) { /* gone */ }
            const gate = api.gate ? api.gate(r) : null;
            if (gate) throw gate;
            if (r.status === 200) {
                const disposition = r.headers.get('content-disposition') || '';
                const name = (/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition) || [])[1] || '';
                // the site's own number for the upload (X-M3D-Version: its submission), else the file's ETag; never file times alone
                const version = r.headers.get('x-m3d-version') || r.headers.get('etag') || [r.headers.get('last-modified') || '', r.headers.get('content-length') || '', name].join('|');
                const sha = r.headers.get('x-content-sha256') || '';
                return { path: p, version, name: decodeName(name), sha: SHA_RE.test(sha) ? sha.toLowerCase() : '' };
            }
            if (!NEXT.has(r.status) && !(r.status >= 300 && r.status < 400)) last = new ApiError(r.status, `http-${r.status}`);
        }
        if (last && last.status >= 500) throw last;
        throw said(404, 'no-upload', '找不到这个任务可以查看的 Blender 文件：还没有上传，或你的账号不能下载它。',
            'No Blender work of this task could be found: nothing was uploaded yet, or your account may not download it.');
    }

    /** A shot in Studio that came from this task (work/site.json) */
    function shotOf(org, taskId) {
        return studio.list().shots.find((s) => s.site && s.site.taskId === taskId && (!s.site.org || s.site.org === org)) || null;
    }
    /** Work of the tasker's own in the shot: Studio's working copy (work/<shot>.blend) */
    const hasLocalWork = (pkg) => isFile(path.join(jobs, pkg, 'work', `${pkg}.blend`));

    /** A fresh folder under tmp/ (the same drive as jobs/, so the shot moves in by a rename) */
    const tmpDir = () => {
        const dir = path.join(root, 'tmp', `review-${crypto.randomBytes(6).toString('hex')}`);
        fs.mkdirSync(dir, { recursive: true });
        return dir;
    };
    /** Download the file into dir, as a transfer → its path */
    function fetchFile(found, dir, signal) {
        const name = found.name || 'work.zip';
        return track(name, (s, onProgress) => download(api, { path: found.path, dir, name: '', fallbackName: name, signal: s, onProgress, mark: false }), signal);
    }

    /**
     * Unpack (a ZIP: Studio's own import; a .blend: a shot folder around it) into dest → the shot's name.
     * repair: the shot is a fix of an upload (Studio names its result <shot>-repair.zip)
     */
    async function unpack(file, dest, { repair, taskId }) {
        fs.mkdirSync(dest, { recursive: true });
        if (/\.blend$/i.test(file)) {
            const stem = path.basename(file).replace(/\.blend$/i, '').replace(/ \(\d+\)$/, '').toLowerCase();
            const pkg = SHOT_RE.test(stem) ? stem : `${String(taskId).toLowerCase().replace(/[^a-z0-9]+/g, '').slice(-40) || 'shot'}-1`;
            const folder = path.join(dest, pkg);
            if (fs.existsSync(folder)) throw said(409, 'there', '这个镜头已经在 Studio 里。', 'This shot is in Studio already.');
            fs.mkdirSync(path.join(folder, 'model_3d'), { recursive: true });
            if (repair) fs.mkdirSync(path.join(folder, 'review'), { recursive: true });
            await fsp.copyFile(file, path.join(folder, 'model_3d', `${pkg}.blend`));
            return pkg;
        }
        // Studio reads "-repair" in the ZIP's name as a fix of an upload
        let zip = file;
        if (repair && !/-repair\.zip$/i.test(file)) {
            zip = file.replace(/(\.zip)?$/i, '-repair.zip');
            await fsp.rename(file, zip);
        }
        // Studio's import, in the exclusive queue (it reads the jobs/ folder to name the shot)
        const out = await exclusive(() => studio.helper('import', zip, dest));
        if (!out || !out.ok) throw said(422, 'not-a-shot', (out && out.zh) || '这个文件不能在 Studio 里打开。请联系管理员。', (out && out.en) || 'Studio cannot open this file. Contact an admin.');
        const names = [...(out.made || []), ...(out.there || [])];
        if (names.length !== 1) throw said(422, 'not-a-shot', '这个文件里没有一个完整的镜头。请联系管理员。', 'This file does not hold exactly one shot. Contact an admin.');
        return names[0];
    }

    /** A shot needs its original video to be worked on: the task's source clip, when the upload had none */
    async function addVideo(folder, { org, taskId }, signal) {
        if (hasVideo(folder) || !org) return;
        const target = path.join(folder, 'target');
        fs.mkdirSync(target, { recursive: true });
        try {
            const file = await track('original.mp4', (s, onProgress) => download(api, { path: `/${encodeURIComponent(org)}/work/tasks/${encodeURIComponent(taskId)}/source`, dir: target, name: 'original.mp4', fallbackName: 'original.mp4', signal: s, onProgress, mark: false }), signal);
            if (path.basename(file) !== 'original.mp4') await fsp.rename(file, path.join(target, 'original.mp4'));
        } catch (_) { /* Studio then says the video is missing */ }
    }

    /**
     * { org, taskId, url?, mode? } → { ok: true, package, mode, kept?, fresh, started } (package: the shot, or for a review its
     * key review-…/<shot>, which studio.open accepts). Rejects with an ApiError that carries { zh, en }
     */
    /** @param {any} [input] @param {{ signal?: AbortSignal }} [options] */
    async function run(input = {}, { signal = undefined } = {}) {
        const org = String(input.org || '');
        const taskId = String(input.taskId || '');
        const mode = input.mode === undefined ? 'review' : input.mode;
        // org: the task's work group when the window knows it; an admin or project reviewer without one leaves it out
        if ((org && !validId(org)) || !validId(taskId) || !MODES.includes(mode)) throw new ApiError(400, 'bad-request');
        let url = '';
        if (input.url !== undefined && input.url !== null && input.url !== '') {
            url = sitePath('file', String(input.url));
            if (!url) throw new ApiError(400, 'bad-request', 'not a file address of this site');
        }
        if (!api.signedIn()) throw new ApiError(401, 'offline-mode');
        if (!studio.state().python) throw new ApiError(409, 'no-studio');
        await studio.setup().catch(() => {});
        fs.mkdirSync(jobs, { recursive: true });

        if (mode === 'fix') {
            const there = shotOf(org, taskId);
            let found = null;
            if (there) {
                // already in Studio: open it as it is, unless the site has a newer upload and nothing here would be lost
                try { found = await find({ org, taskId, url }); } catch (e) { if (e.status === 0) found = null; else if (e.code === 'no-upload') found = null; else throw e; }
                const newer = found && there.site.version !== found.version && !(found.sha && studio.madeHere?.(there.package, found.sha));
                if (!newer || hasLocalWork(there.package)) {
                    // a copy an earlier version of the app fetched does not know its desk (returned: the tasker's own task, of no desk)
                    const kept = studio.siteOf?.(there.package) || {};
                    if (found && kept.mode === 'fix' && kept.desk === undefined && !kept.returned) studio.updateSite?.(there.package, { desk: deskOf(found.path) });
                    const out = await studio.open(there.package);
                    return {
                        ok: true, package: there.package, mode, fresh: false, started: Boolean(out && out.started), ...asks(out),
                        ...(newer ? {
                            kept: true,
                            zh: '网站上有更新的上传，但这个镜头在 Studio 里已有你的修改，所以保留了你的工作。',
                            en: 'The site has a newer upload, but this shot has your own work in Studio, so your work was kept.'
                        } : {})
                    };
                }
            }
            // nothing of the tasker's own in it (or no shot yet): the newer copy is downloaded and unpacked in tmp/ first; the
            // older copy goes only once the new one is complete
            found ||= await find({ org, taskId, url });
            const dir = tmpDir();
            try {
                const file = await fetchFile(found, dir, signal);
                const part = path.join(dir, 'unpacked');
                const pkg = await unpack(file, part, { repair: true, taskId });
                await addVideo(path.join(part, pkg), { org, taskId }, signal);
                if (signal && signal.aborted) throw Object.assign(new Error('stopped'), { stopped: true });
                await exclusive(async () => {
                    const into = path.join(jobs, pkg);
                    const old = there && there.package !== pkg ? path.join(jobs, there.package) : '';
                    // a copy holding work of the tasker's own is never replaced
                    if (hasLocalWork(pkg) || (old && hasLocalWork(there.package))) throw said(409, 'there', '这个镜头已经在 Studio 里，并且有你的修改。', 'This shot is in Studio already, with your own work in it.');
                    // the older copies aside, the new one in, then the old ones gone (put back if the new one cannot move in)
                    const moved = [];
                    for (const [from, to] of [[into, path.join(dir, 'old')], [old, path.join(dir, 'old-other')]]) {
                        if (from && fs.existsSync(from)) { await fsp.rename(from, to); moved.push([from, to]); }
                    }
                    try {
                        await fsp.rename(path.join(part, pkg), into);
                    } catch (e) {
                        for (const [from, to] of moved.reverse()) await fsp.rename(to, from).catch(() => {});
                        throw e;
                    }
                });
                studio.setSite(pkg, { taskId, org, code: String(input.code || '').slice(0, 100), downloadedAt: new Date().toISOString(), mode: 'fix', version: found.version, desk: deskOf(found.path) });
                const out = await studio.open(pkg);
                return { ok: true, package: pkg, mode, fresh: true, started: Boolean(out && out.started), ...asks(out) };
            } finally {
                await fsp.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
            }
        }

        // review: a read-only copy, the newest each time, in its own folder
        const found = await find({ org, taskId, url });
        const folder = `review-${crypto.createHash('sha256').update(`${org}/${taskId}`).digest('hex').slice(0, 12)}`;
        const dest = path.join(jobs, '.incoming', folder);
        const dir = tmpDir();
        try {
            const file = await fetchFile(found, dir, signal);
            const part = path.join(dir, 'unpacked');
            const pkg = await unpack(file, part, { repair: false, taskId });
            if (!blendIn(path.join(part, pkg))) throw said(422, 'no-blend', '最新上传里没有 Blender 文件。请让上传的人重新上传完整的 ZIP。', 'The latest upload holds no Blender file. Ask the person who made it for a complete ZIP.');
            await exclusive(async () => {
                await fsp.rm(dest, { recursive: true, force: true, maxRetries: 3 });
                fs.mkdirSync(dest, { recursive: true });
                await fsp.rename(path.join(part, pkg), path.join(dest, pkg));
            });
            const out = await studio.open(`${folder}/${pkg}`);
            return { ok: true, package: `${folder}/${pkg}`, mode, fresh: true, started: Boolean(out && out.started), ...asks(out) };
        } finally {
            await fsp.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
        }
    }

    return { run, find, candidates };
}

/** Blender has another shot open: the window asks "Switch to this shot?" and opens it with studio.open(package, { switch: true }) */
const asks = (out) => (out && out.askSwitch ? { askSwitch: true, current: String(out.current || '') } : {});

function decodeName(n) {
    try { return decodeURIComponent(n); } catch (_) { return n; }
}

module.exports = { createReview };
