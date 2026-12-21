'use strict';

// The tasker's work between the site and Studio: may a shot be downloaded or uploaded, the checks before an upload (not
// another task's shot, still this person's, passed in Studio), and a task's shot into Studio (toStudio)

const fs = require('fs');
const path = require('path');
const { stageReplacement } = require('../studio/repairs');
const { validId } = require('../shared/rules');
const { ApiError } = require('../net/api');
const { download, Stopped, safeName } = require('../transfers/files');
const { NAME_RE, SHOT_ZIP_RE, isActive, pct, zipStem } = require('../shared/shots');
const { need, str, said, failed, errorText } = require('../shared/helpers');

const STUDIO_LOOK_MS = 2000;
const wait = (ms, signal) => new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); if (signal) signal.removeEventListener('abort', done); resolve(undefined); }
    if (signal) signal.addEventListener('abort', done, { once: true });
});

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
    /**
     * Is this ZIP one Studio's check passed (the finished ZIP of a shot whose last check passed)? shots: the list read once
     * for this action (studio.listVerified(), so every finished ZIP is read)
     */
    function passedZip(file, shots) {
        return Boolean(studio.packageOfZip(file, shots));
    }
    /** The shot a picked ZIP is (its finished ZIP, else a shot named like it): for the Studio check sent with the upload */
    function packageOfFile(file, shots) {
        const stem = zipStem(file);
        return studio.packageOfZip(file, shots) || (NAME_RE.test(stem) && shots.some((x) => x.package === stem) ? stem : '');
    }
    /** What an upload of a picked ZIP needs to know of Studio, from one reading of the shots */
    async function pickedZip(file) {
        const shots = (await studio.listVerified()).shots;
        const pkg = packageOfFile(file, shots);
        return { shots, pkg, passed: passedZip(file, shots) };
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
        const session = api.sessionSignal();
        sameGroup(group);
        const { shots, pkg, passed } = await pickedZip(file);
        otherTask(pkg, taskId, shots);
        if (!unchecked && !passed) {
            throw said(409, 'unchecked', '这个 ZIP 已经不是通过 Studio 检查的那个了，请在任务里重新上传。', 'This ZIP is no longer the one that passed the check in Studio: upload it again from the task.');
        }
        session.throwIfAborted();
        await mayUpload(group, taskId);
        session.throwIfAborted();
        return startUpload(group, taskId, file, undefined, { ...studio.checkFields(pkg, shots), ...(unchecked ? { unchecked: true } : { expectedZip: shots.find((x) => x.package === pkg)?.zip?.sha256 }) },
            () => uploadPicked(group, taskId, file, { unchecked }));
    }
    /** Upload a shot's passed ZIP from Studio's finished folder, after the same checks; then Studio's upload mark. Retry runs this again */
    async function uploadFromStudio(group, taskId, pkg) {
        const session = api.sessionSignal();
        sameGroup(group);
        const shots = (await studio.listVerified()).shots;
        otherTask(pkg, taskId, shots);
        const file = studio.finishedZip(pkg, shots);
        if (!file) throw said(409, 'no-zip', '这个镜头在 Studio 里还没有通过检查的 ZIP，请先在 Studio 里检查。', 'This shot has no passed ZIP in Studio yet: check it in Studio first.');
        session.throwIfAborted();
        await mayUpload(group, taskId);
        session.throwIfAborted();
        const expectedZip = shots.find((x) => x.package === pkg)?.zip?.sha256;
        return startUpload(group, taskId, file, async () => {
            const marked = await studio.helper('mark', pkg, 'website', expectedZip);
            if (!marked.ok) throw new Error(marked.en || 'Check the delivery status in Studio.');
            send('studio', { changed: true });
        }, { ...studio.checkFields(pkg, shots), expectedZip }, () => uploadFromStudio(group, taskId, pkg), pkg);
    }

    /** A shot of Studio that belongs to another task: never uploaded as this one */
    function otherTask(pkg, taskId, shots) {
        const shot = pkg ? (shots || studio.list().shots).find((x) => x.package === pkg) : null;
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
        const session = api.sessionSignal();
        const group = org();
        const base = `/${encodeURIComponent(group)}/work/tasks/${encodeURIComponent(taskId)}`;
        await studio.setup().catch(() => {});
        session.throwIfAborted();
        const there = studio.list().shots.find((x) => x.site && x.site.taskId === taskId && (!x.site.org || x.site.org === group));
        const quick = async (pkg, extra = {}) => {
            const t = transferStart('down', pkg, { taskId, studio: true });
            const out = open ? await openShot(pkg).catch(() => null) : null;
            t.update({ state: 'done', pct: 100, name: pkg, package: pkg, already: true, opened: Boolean(out && !out.askSwitch), ...(out && out.askSwitch ? { askSwitch: true, current: out.current } : {}), ...extra });
            return { id: t.id };
        };
        // one download per task at a time: a second click (row, detail, "all") follows the one already running
        const going = [...transfers.values()].find((x) => x.info.taskId === taskId && x.info.kind === 'down' && x.info.studio && isActive(x.info.state));
        if (going) return { id: going.info.id };
        let row = null;
        if (there && !there.fix) { try { row = await api.get(`${base}/row`); } catch (_) { row = null; } }
        session.throwIfAborted();
        // a returned task whose copy here is the old one (no review notes, not a repair): that copy is kept aside in
        // previous-shots/ and the repair package is fetched, so the old, rejected ZIP is never what goes back
        if (there && !(row && row.state === 'fix' && !there.fix)) return quick(there.package);
        function ensureClosed() {
            const now = studio.running() ? studio.readNow() : null;
            if (now && now.package === there.package) {
                const e = new ApiError(409, 'studio-open', 'Close Ybtianke Studio first: this shot came back to fix and a new copy is needed.');
                e.zh = '请先关闭 Ybtianke Studio：这个镜头被退回修改，需要下载新的副本。';
                e.en = e.message;
                throw e;
            }
        }
        if (there) ensureClosed();
        if (!row) { try { row = await api.get(`${base}/row`); } catch (_) { row = null; } }
        session.throwIfAborted();
        // the same shot already in Studio from offline work (a USB stick, a ZIP): linked to the task, never downloaded twice
        const pkgName = row && typeof row.pkg === 'string' && NAME_RE.test(row.pkg) ? row.pkg : '';
        const offline = pkgName && studio.list().shots.find((x) => x.package === pkgName && !x.site);
        if (offline) {
            studio.setSite(pkgName, { taskId, org: group, code: str(code, 100) || String(row.code || ''), downloadedAt: '', linkedAt: new Date().toISOString() });
            send('studio', { changed: true });
            return quick(pkgName, { linked: true });
        }
        await mayDownload(base);
        session.throwIfAborted();
        const jobsDir = path.join(studioRoot, 'jobs');
        // Blender watches jobs/. A returned shot must stay usable until a complete replacement exists.
        const downloadDir = there ? path.join(studioRoot, 'incoming-repairs') : jobsDir;
        fs.mkdirSync(downloadDir, { recursive: true });
        const started = [...transfers.values()].find(x => x.info.taskId === taskId && x.info.studio && isActive(x.info.state));
        if (started) return { id: started.info.id };
        const own = Boolean(row && (row.state === 'fix' || row.state === 'review'));
        // the name Studio expects: <shot>.zip, or <shot>-repair.zip for a fix (the site's row says which)
        const zipName = row && typeof row.zip === 'string' && SHOT_ZIP_RE.test(row.zip) ? row.zip : '';
        // tried again: the whole way from the top (the shot may be in Studio by now, or the task returned meanwhile)
        const again = () => { sameGroup(group); return toStudio(taskId, name, code, { open }); };
        const t = transferStart('down', zipName || safeName(str(name, 200), `${taskId}.zip`), { taskId, studio: true }, again);
        let version = '';
        let backup = null;
        let receivedName = zipName;
        const fetchTo = (p, signal) => download(api, {
            path: p, dir: downloadDir, name: receivedName, onName: n => { receivedName = n; t.update({ name: n }); }, fallbackName: safeName(str(name, 200), `${taskId}.zip`), signal,
            onVersion: (v) => { version = v; },
            onProgress: (received, total) => t.update({ received, total, pct: pct(received, total), state: 'running', text: '' }),
            onRetry: (seconds) => t.update({ state: 'retry', text: String(seconds), resumes: true })
        });
        t.run((signal) => (own ? fetchTo(`${base}/download`, signal) : fetchTo(`${base}/package`, signal).catch((e) => {
            if (e instanceof ApiError && e.status === 404) return fetchTo(`${base}/download`, signal);
            throw e;
        }))).then((file) => {
            t.signal.throwIfAborted();
            if (there) {
                ensureClosed();
                backup = stageReplacement(studioRoot, there.package, file);
                file = backup.target;
                send('studio', { changed: true });
            }
            return intoStudio(file, pkgName, t.signal);
        }).then(async ({ file, before, unpacked }) => {
            t.signal.throwIfAborted();
            const shots = studio.list().shots;
            const stem = zipStem(file);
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
            if (backup && pkg !== there.package) throw new ApiError(422, 'not-a-shot', pkg);
            // the upload's version number (X-M3D-Version), and whether it is a fix: review.js compares it with the site's latest
            studio.setSite(pkg, { taskId, org: group, code: str(code, 100), downloadedAt: new Date().toISOString(), ...(version ? { version } : {}), ...(row && row.state === 'fix' ? { mode: 'fix' } : {}) });
            if (backup) backup.commit();
            backup = null;
            // straight into Studio, editable; a shot Studio cannot use says why instead
            const shot = studio.list().shots.find((x) => x.package === pkg);
            const problem = shot && shot.problem ? shot.problem[lang()] || shot.problem.en : '';
            const out = problem || !open ? null : await openShot(pkg).catch(() => null);
            t.update({ state: 'done', pct: 100, path: file, name: pkg, package: pkg, opened: Boolean(out && !out.askSwitch), text: problem, ...(out && out.askSwitch ? { askSwitch: true, current: out.current } : {}) });
            if (!t.signal.aborted) transferNote(true, T().toStudio, pkg);
            send('studio', { changed: true });
        }).catch((err) => {
            if (backup) {
                try { backup.restore(); } catch (restoreError) { err = restoreError; }
                send('studio', { changed: true });
            }
            const stopped = t.signal.aborted || err instanceof Stopped || (err && err.stopped);
            t.update({ state: stopped ? 'stopped' : 'failed', ...(stopped ? { text: '' } : failed(err)) });
            if (!stopped) transferNote(false, T().toStudioFailed, `${t.info.name}: ${errorText(err)}`);
        }).finally(() => t.done());
        return { id: t.id };
    }

    /**
     * The downloaded ZIP unpacked by Studio's own rules, one unpack at a time, with the shots there just before it (a shot
     * another download brings is not taken for this one). While Studio is open it unpacks jobs/ itself (the app never races
     * it): the ZIP waits there until its shot appears, or Studio is closed and the app unpacks it
     */
    async function intoStudio(file, pkgName, signal) {
        const before = new Set(studio.list().shots.map((x) => x.package));
        const stem = zipStem(file);
        const wants = [pkgName, NAME_RE.test(stem) ? stem : ''].filter(Boolean);
        while (studio.running()) {
            if (signal && signal.aborted) throw new Stopped();
            const now = studio.list();
            const fresh = now.shots.filter((x) => !before.has(x.package) && !x.site);
            if (wants.some((p) => now.shots.some((x) => x.package === p)) || (!wants.length && fresh.length === 1)
                || (!now.zips.includes(path.basename(file)) && fresh.length > 0)) {
                return { file, before, unpacked: { ok: true, errors: [] } };
            }
            await wait(STUDIO_LOOK_MS, signal);
        }
        return studio.exclusive(async () => {
            const unpacked = studio.state().python ? await studio.unpackNow() : { ok: false, en: 'Ybtianke Studio is not installed.', zh: '没有安装 Ybtianke Studio。' };
            return { file, before, unpacked };
        });
    }

    const org = () => {
        const a = api.account();
        need(a && validId(a.orgId || ''), 'no work group');
        return a.orgId;
    };

    return { org, mayDownload, uncheckedFiles, uploadPicked, uploadFromStudio, otherTask, packageOfFile, passedZip, pickedZip, toStudio, intoStudio };
}

module.exports = { createWorkFlow, stageReplacement };
