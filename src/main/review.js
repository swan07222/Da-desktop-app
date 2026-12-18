'use strict';

// A task's latest Blender work from the website, into Ybtianke Studio (channel studio.review), for any signed-in role:
//   - mode 'review': a read-only copy. It goes to jobs/.incoming/review-<12 hex of org/task>/<shot>, the folder Studio already
//     lists apart from the shots and opens read-only ("Inspect", desk.peek): it can never be taken for the tasker's own shot,
//     and the next review of the same task replaces it. Studio opens it through app/settings/open.json { package:
//     'review-…/<shot>' } (flow.py _take_open_request).
//   - mode 'fix': a working shot in jobs/<shot>, linked to the task by work/site.json (as work.toStudio links it), so Studio
//     opens it editable and "Upload from Studio" sends the fixed work back. A shot already in Studio is opened as it is; it is
//     downloaded again only when the site has a newer upload and the local copy holds no work of its own.
// Never through an address that claims the shot (/download, /package of the workbench): only the result addresses, which
// leave the claim alone. Kept apart from Electron so it can be tested with a stub API and a stub Studio (test/review.test.js).

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { ApiError } = require('./api');
const { validId, sitePath } = require('../rules');

const MODES = ['review', 'fix'];
const SHOT_RE = /^[a-z0-9]+(?:_[a-z0-9]+)*-\d+$/;
const VIDEO_TYPES = ['.mp4', '.mov', '.mkv', '.avi', '.m4v'];
/** A project id at the front of a task id (the site names shots <project id>-<code>) */
const PROJECT_OF = /^(p-\d{8}-[0-9a-f]{6,16})-[^/]+$/;
/** Answers that mean "not through this address, try the next" */
const NEXT = new Set([400, 403, 404, 409, 410]);

/** Words the window shows when it does not work: { zh, en } on an ApiError */
function said(status, code, zh, en) {
    const e = new ApiError(status, code, en);
    e.zh = zh;
    e.en = en;
    return e;
}

const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } };
const hasVideo = (folder) => { try { return fs.readdirSync(path.join(folder, 'target')).some((n) => VIDEO_TYPES.includes(path.extname(n).toLowerCase())); } catch (_) { return false; } };
const blendIn = (folder) => {
    if (isFile(path.join(folder, 'start.blend'))) return true;
    try { return fs.readdirSync(path.join(folder, 'model_3d')).some((n) => /\.blend$/i.test(n)); } catch (_) { return false; }
};

/**
 * api: src/main/api.js; studio: src/main/studio.js; root: Studio's folder (Documents\Model3D Studio); download: files.js
 * download (tests pass a stub); lang(): 'zh' | 'en'
 */
function createReview({ api, studio, root, download, lang = () => 'zh' }) {
    const jobs = path.join(root, 'jobs');

    /** The addresses the latest upload of a task may come from, first the one the window named */
    async function candidates({ org, taskId, url }) {
        const out = [];
        if (url) out.push(url);
        const o = encodeURIComponent(org);
        const t = encodeURIComponent(taskId);
        // the shot's owner and admins (workbench; no claim). Someone with no work group (an admin, a project reviewer) has none
        if (org) out.push(`/${o}/work/tasks/${t}/result`);
        // dispatchers and admins: the project's review
        let project = (PROJECT_OF.exec(taskId) || [])[1] || '';
        if (!project && org) {
            try { project = String((await api.get(`/${o}/work/tasks/${t}/row`)).projectId || ''); } catch (_) { project = ''; }
        }
        if (validId(project)) out.push(`/dispatch/projects/${encodeURIComponent(project)}/tasks/${t}/result`);
        // the project's reviewers (never claims the shot)
        out.push(`/reviewer/tasks/${t}/package`);
        // team leaders and their reviewers: the team's latest upload, during team review and after it
        out.push(`/team/review/tasks/${t}/package`);
        // the repair group: a rejected upload
        if (org) out.push(`/${o}/work/tasks/${t}/repair-download`);
        return [...new Set(out)];
    }

    /**
     * The first address that answers with the file: { path, version, name } (the body is not read: download() fetches it).
     * version: what tells one upload from the next (ETag, else time, size and name)
     */
    async function find(input) {
        let last = null;
        for (const p of await candidates(input)) {
            let r;
            try {
                r = await api.authed(p, { headers: { Accept: '*/*' }, timeoutMs: 60_000 });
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
                return { path: p, version, name: decodeName(name) };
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

    /** Download the file into a fresh folder under tmp/ → its path */
    async function fetchFile(found, signal) {
        const dir = path.join(root, 'tmp', `review-${crypto.randomBytes(6).toString('hex')}`);
        fs.mkdirSync(dir, { recursive: true });
        const file = await download(api, { path: found.path, dir, name: '', fallbackName: found.name || 'work.zip', signal });
        return { dir, file };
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
        const out = await studio.helper('import', zip, dest);
        if (!out || !out.ok) throw said(422, 'not-a-shot', (out && out.zh) || '这个文件不能在 Studio 里打开。', (out && out.en) || 'Studio cannot open this file.');
        const names = [...(out.made || []), ...(out.there || [])];
        if (names.length !== 1) throw said(422, 'not-a-shot', '这个文件里没有一个完整的镜头。', 'This file does not hold exactly one shot.');
        return names[0];
    }

    /** A shot needs its original video to be worked on: the task's source clip, when the upload had none */
    async function addVideo(folder, { org, taskId }, signal) {
        if (hasVideo(folder) || !org) return;
        const target = path.join(folder, 'target');
        fs.mkdirSync(target, { recursive: true });
        try {
            const file = await download(api, { path: `/${encodeURIComponent(org)}/work/tasks/${encodeURIComponent(taskId)}/source`, dir: target, name: 'original.mp4', fallbackName: 'original.mp4', signal });
            if (path.basename(file) !== 'original.mp4') await fsp.rename(file, path.join(target, 'original.mp4'));
        } catch (_) { /* Studio then says the video is missing */ }
    }

    /**
     * { org, taskId, url?, mode? } → { ok: true, package, mode, kept?, fresh, started } (package: the shot, or for a review its
     * key review-…/<shot>, which studio.open accepts). Rejects with an ApiError that carries { zh, en }
     */
    async function run(input = {}, { signal } = {}) {
        const org = String(input.org || '');
        const taskId = String(input.taskId || '');
        const mode = input.mode === undefined ? 'review' : input.mode;
        // org: the task's work group when the window knows it; an admin or project reviewer without one leaves it out
        if ((org && !validId(org)) || !validId(taskId) || !MODES.includes(mode)) throw said(400, 'bad-request', '请求有误。', 'Bad request.');
        let url = '';
        if (input.url !== undefined && input.url !== null && input.url !== '') {
            url = sitePath('file', String(input.url));
            if (!url) throw said(400, 'bad-request', '这不是本网站的文件地址。', 'Not a file address of this site.');
        }
        if (!api.signedIn()) throw said(401, 'offline-mode', '请先登录。', 'Sign in first.');
        if (!studio.state().python) throw said(409, 'no-studio', '没有安装 Ybtianke Studio。', 'Ybtianke Studio is not installed.');
        await studio.setup().catch(() => {});
        fs.mkdirSync(jobs, { recursive: true });

        if (mode === 'fix') {
            const there = shotOf(org, taskId);
            let found = null;
            if (there) {
                // already in Studio: open it as it is, unless the site has a newer upload and nothing here would be lost
                try { found = await find({ org, taskId, url }); } catch (e) { if (e.status === 0) found = null; else if (e.code === 'no-upload') found = null; else throw e; }
                const newer = found && there.site.version !== found.version;
                if (!newer || hasLocalWork(there.package)) {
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
                // nothing of the tasker's own in it: the older copy goes, the newer one comes
                await fsp.rm(path.join(jobs, there.package), { recursive: true, force: true, maxRetries: 3 });
            }
            found ||= await find({ org, taskId, url });
            const { dir, file } = await fetchFile(found, signal);
            try {
                const pkg = await unpack(file, jobs, { repair: true, taskId });
                if (!there && hasLocalWork(pkg)) throw said(409, 'there', '这个镜头已经在 Studio 里，并且有你的修改。', 'This shot is in Studio already, with your own work in it.');
                await addVideo(path.join(jobs, pkg), { org, taskId }, signal);
                studio.setSite(pkg, { taskId, org, code: String(input.code || '').slice(0, 100), downloadedAt: new Date().toISOString(), mode: 'fix', version: found.version });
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
        const { dir, file } = await fetchFile(found, signal);
        try {
            const part = path.join(dir, 'unpacked');
            const pkg = await unpack(file, part, { repair: false, taskId });
            if (!blendIn(path.join(part, pkg))) throw said(422, 'no-blend', '最新上传里没有 Blender 文件。', 'The latest upload holds no Blender file.');
            await fsp.rm(dest, { recursive: true, force: true, maxRetries: 3 });
            fs.mkdirSync(dest, { recursive: true });
            await fsp.rename(path.join(part, pkg), path.join(dest, pkg));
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
