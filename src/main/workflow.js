'use strict';

// The tasker's work between the site and Studio: may a shot be downloaded or uploaded, the checks before an upload (not
// another task's shot, still this person's, passed in Studio), and a task's shot into Studio (toStudio)

const fs = require('fs');
const path = require('path');
const { validId } = require('../rules');
const { ApiError } = require('./api');
const { download, Stopped, safeName } = require('./files');
const { NAME_RE } = require('./studio');
const { need, str, said, failed, errorText } = require('./helpers');

function createWorkFlow(ctx) {
    const { api, studio, studioRoot, send, lang, T, openShot, transfers, transferStart, transferNote, startUpload } = ctx;
    /**
     * Ask the site whether a shot may be downloaded (it answers why not). Its "the source clip is missing" (404, gone: false)
     * is not the last word: a shot with only the client's pack still downloads, and the download itself says when it cannot
     */
    async function mayDownload(base) {
        try {
            await api.get(`${base}/can-download.json`);
        } catch (e) {
            if (!(e instanceof ApiError && e.status === 404 && e.data && e.data.gone === false)) throw e;
        }
    }
    /**
     * Before an upload: is the task still this person's? A task given to someone else while it was open in Studio keeps
     * its work in Studio, but is not uploaded. (A shot already uploaded has no row: the site then decides.)
     */
    async function mayUpload(group, taskId) {
        let row = null;
        try { row = await api.get(`/${encodeURIComponent(group)}/work/tasks/${encodeURIComponent(taskId)}/row`); } catch (_) { row = null; }
        if (row && typeof row.claim === 'string' && row.claim && row.claim !== 'mine') {
            throw said(409, 'not-yours', `这个任务已经分给了${row.claimName ? ` ${String(row.claimName).slice(0, 60)} ` : '别人'}，不能再上传。你的工作保留在 Studio 里。`,
                `This task now belongs to ${row.claimName ? String(row.claimName).slice(0, 60) : 'someone else'}, so it cannot be uploaded. Your work stays in Studio.`);
        }
        return row;
    }
    /** Is this ZIP one Studio's check passed (the finished ZIP of a shot whose last check passed)? */
    function passedZip(file) {
        return Boolean(studio.packageOfZip(file));
    }
    /** The shot a picked ZIP is (its finished ZIP, else a shot named like it): for the Studio check sent with the upload */
    function packageOfFile(file) {
        const stem = path.basename(file).replace(/\.zip$/i, '').replace(/-repair$/i, '').replace(/ \(\d+\)$/, '');
        return studio.packageOfZip(file) || (NAME_RE.test(stem) && studio.list().shots.some((x) => x.package === stem) ? stem : '');
    }
    const uncheckedFiles = new Map(); // token → file, for "upload it unchecked anyway"
    /** A retry (upload, download into Studio) in the same work group only (signed in to another one since: the task is not there) */
    function sameGroup(group) {
        if (org() !== group) throw said(409, 'other-group', '你已经换了工作组，这个传输不能再重试。', 'You are in another work group now, so this transfer cannot be tried again.');
    }
    /**
     * Upload a picked ZIP for a task, after its checks: not another task's shot, still this person's task, and (unless the
     * tasker said "upload it unchecked") passed in Studio. Retry runs this again, checks and all
     */
    async function uploadPicked(group, taskId, file, { unchecked = false } = {}) {
        sameGroup(group);
        otherTask(packageOfFile(file), taskId);
        if (!unchecked && !passedZip(file)) {
            throw said(409, 'unchecked', '这个 ZIP 已经不是通过 Studio 检查的那个了，请在任务里重新上传。', 'This ZIP is no longer the one that passed the check in Studio: upload it again from the task.');
        }
        await mayUpload(group, taskId);
        return startUpload(group, taskId, file, undefined, { ...studio.checkFields(packageOfFile(file)), ...(unchecked ? { unchecked: true } : {}) },
            () => uploadPicked(group, taskId, file, { unchecked }));
    }
    /** Upload a shot's passed ZIP from Studio's finished folder, after the same checks; then Studio's upload mark. Retry runs this again */
    async function uploadFromStudio(group, taskId, pkg) {
        sameGroup(group);
        otherTask(pkg, taskId);
        const file = studio.finishedZip(pkg);
        if (!file) throw said(409, 'no-zip', '这个镜头在 Studio 里还没有通过检查的 ZIP，请先在 Studio 里检查。', 'This shot has no passed ZIP in Studio yet: check it in Studio first.');
        await mayUpload(group, taskId);
        return startUpload(group, taskId, file, async () => {
            try { await studio.helper('mark', pkg, 'website'); } catch (_) { /* Studio then still shows it as not handed in */ }
            send('studio', { changed: true });
        }, studio.checkFields(pkg), () => uploadFromStudio(group, taskId, pkg));
    }

    /** A shot of Studio that belongs to another task: never uploaded as this one */
    function otherTask(pkg, taskId) {
        const shot = pkg ? studio.list().shots.find((x) => x.package === pkg) : null;
        if (shot && shot.site && shot.site.taskId && shot.site.taskId !== taskId) {
            throw said(409, 'other-task', `这个 ZIP 属于另一个任务（${shot.site.code || shot.site.taskId}），不能上传到这里。`,
                `This ZIP belongs to another task (${shot.site.code || shot.site.taskId}), so it cannot be uploaded here.`);
        }
    }

    /**
     * A shot into Studio from the website (see 'work.toStudio'); open: open it in Studio once it is there. Returns the
     * transfer's id at once
     */
    async function toStudio(taskId, name, code, { open = true } = {}) {
        const group = org();
        const base = `/${encodeURIComponent(group)}/work/tasks/${encodeURIComponent(taskId)}`;
        await studio.setup().catch(() => {});
        const there = studio.list().shots.find((x) => x.site && x.site.taskId === taskId && (!x.site.org || x.site.org === group));
        const quick = async (pkg, extra = {}) => {
            const t = transferStart('down', pkg, { taskId, studio: true });
            const out = open ? await openShot(pkg).catch(() => null) : null;
            t.update({ state: 'done', pct: 100, name: pkg, package: pkg, already: true, opened: Boolean(out && !out.askSwitch), ...(out && out.askSwitch ? { askSwitch: true, current: out.current } : {}), ...extra });
            return { id: t.id };
        };
        // one download per task at a time: a second click (row, detail, "all") follows the one already running
        const going = [...transfers.values()].find((x) => x.info.taskId === taskId && x.info.kind === 'down' && x.info.studio && ['queued', 'running', 'retry'].includes(x.info.state));
        if (going) return { id: going.info.id };
        let row = null;
        if (there && !there.fix) { try { row = await api.get(`${base}/row`); } catch (_) { row = null; } }
        // a returned task whose copy here is the old one (no review notes, not a repair): that copy is kept aside in
        // previous-shots/ and the repair package is fetched, so the old, rejected ZIP is never what goes back
        if (there && !(row && row.state === 'fix' && !there.fix)) return quick(there.package);
        if (there) {
            const now = studio.running() ? studio.readNow() : null;
            if (now && now.package === there.package) {
                const e = new ApiError(409, 'studio-open', 'Close Ybtianke Studio first: this shot came back to fix and a new copy is needed.');
                e.zh = '请先关闭 Ybtianke Studio：这个镜头被退回修改，需要下载新的副本。';
                e.en = e.message;
                throw e;
            }
            const aside = path.join(studioRoot, 'previous-shots');
            fs.mkdirSync(aside, { recursive: true });
            fs.renameSync(path.join(studioRoot, 'jobs', there.package), path.join(aside, `${there.package}-${new Date().toISOString().replace(/[:.]/g, '-')}`));
            send('studio', { changed: true });
        }
        if (!row) { try { row = await api.get(`${base}/row`); } catch (_) { row = null; } }
        // the same shot already in Studio from offline work (a USB stick, a ZIP): linked to the task, never downloaded twice
        const pkgName = row && typeof row.pkg === 'string' && NAME_RE.test(row.pkg) ? row.pkg : '';
        const offline = pkgName && studio.list().shots.find((x) => x.package === pkgName && !x.site);
        if (offline) {
            studio.setSite(pkgName, { taskId, org: group, code: str(code, 100) || String(row.code || ''), downloadedAt: '', linkedAt: new Date().toISOString() });
            send('studio', { changed: true });
            return quick(pkgName, { linked: true });
        }
        await mayDownload(base);
        const jobsDir = path.join(studioRoot, 'jobs');
        fs.mkdirSync(jobsDir, { recursive: true });
        const own = Boolean(row && (row.state === 'fix' || row.state === 'review'));
        // the name Studio expects: <shot>.zip, or <shot>-repair.zip for a fix (the site's row says which)
        const zipName = row && typeof row.zip === 'string' && /^[a-z0-9]+(?:_[a-z0-9]+)*-\d+(?:-repair)?\.zip$/.test(row.zip) ? row.zip : '';
        // tried again: the whole way from the top (the shot may be in Studio by now, or the task returned meanwhile)
        const again = () => { sameGroup(group); return toStudio(taskId, name, code, { open }); };
        const t = transferStart('down', zipName || safeName(str(name, 200), `${taskId}.zip`), { taskId, studio: true }, again);
        let version = '';
        const fetchTo = (p) => download(api, {
            path: p, dir: jobsDir, name: zipName, fallbackName: safeName(str(name, 200), `${taskId}.zip`), signal: t.signal,
            onVersion: (v) => { version = v; },
            onProgress: (received, total) => t.update({ received, total, pct: total ? Math.min(99, Math.floor((received / total) * 100)) : 0, state: 'running', text: '' }),
            onRetry: (seconds) => t.update({ state: 'retry', text: String(seconds), resumes: true })
        });
        t.turn().then(() => (own ? fetchTo(`${base}/download`) : fetchTo(`${base}/package`).catch((e) => {
            if (e instanceof ApiError && e.status === 404) return fetchTo(`${base}/download`);
            throw e;
        }))).then((file) => unpackOne(async () => {
            // one unpack at a time, and the shots there just before it: a shot another download brings is not taken for this one
            const before = new Set(studio.list().shots.map((x) => x.package));
            const unpacked = studio.state().python ? await studio.helper('unpack') : { ok: false, en: 'Ybtianke Studio is not installed.', zh: '没有安装 Ybtianke Studio。' };
            return { file, before, unpacked };
        })).then(async ({ file, before, unpacked }) => {
            const shots = studio.list().shots;
            const stem = path.basename(file).replace(/\.zip$/i, '').replace(/-repair$/i, '').replace(/ \(\d+\)$/, '');
            // what Studio says this very ZIP made (a helper of an older Studio does not say: then the shot that is new)
            const made = unpacked && unpacked.unpacked && Array.isArray(unpacked.unpacked[path.basename(file)])
                ? unpacked.unpacked[path.basename(file)].filter((p) => typeof p === 'string' && shots.some((x) => x.package === p)) : null;
            const fresh = shots.filter((x) => !before.has(x.package) && !x.site);
            const pkg = NAME_RE.test(stem) && shots.some((x) => x.package === stem) ? stem
                : made ? (made.length === 1 ? made[0] : '')
                : fresh.length === 1 ? fresh[0].package : '';
            if (!pkg) {
                const why = !unpacked.ok ? unpacked[lang()] || unpacked.en : (unpacked.errors || []).map((e) => e[lang()] || e.en).join(' ') || 'no shot in the ZIP';
                throw new ApiError(422, 'not-a-shot', why);
            }
            // the upload's version number (X-M3D-Version), and whether it is a fix: review.js compares it with the site's latest
            studio.setSite(pkg, { taskId, org: group, code: str(code, 100), downloadedAt: new Date().toISOString(), ...(version ? { version } : {}), ...(row && row.state === 'fix' ? { mode: 'fix' } : {}) });
            // straight into Studio, editable; a shot Studio cannot use says why instead
            const shot = studio.list().shots.find((x) => x.package === pkg);
            const problem = shot && shot.problem ? shot.problem[lang()] || shot.problem.en : '';
            const out = problem || !open ? null : await openShot(pkg).catch(() => null);
            t.update({ state: 'done', pct: 100, path: file, name: pkg, package: pkg, opened: Boolean(out && !out.askSwitch), text: problem, ...(out && out.askSwitch ? { askSwitch: true, current: out.current } : {}) });
            transferNote(true, T().toStudio, pkg);
            send('studio', { changed: true });
        }).catch((err) => {
            const stopped = err instanceof Stopped || (err && err.stopped);
            t.update({ state: stopped ? 'stopped' : 'failed', ...(stopped ? { text: '' } : failed(err)) });
            if (!stopped) transferNote(false, T().toStudioFailed, `${t.info.name}: ${errorText(err)}`);
        }).finally(() => t.done());
        return { id: t.id };
    }

    // Studio's unpack takes every ZIP in jobs/: two at once would each see the other's shot as new
    let unpacking = Promise.resolve();
    function unpackOne(work) {
        const run = unpacking.then(work, work);
        unpacking = run.catch(() => {});
        return run;
    }

    const org = () => {
        const a = api.account();
        need(a && validId(a.orgId || ''), 'no work group');
        return a.orgId;
    };

    return { org, mayDownload, uncheckedFiles, uploadPicked, uploadFromStudio, otherTask, packageOfFile, passedZip, toStudio };
}

module.exports = { createWorkFlow };
