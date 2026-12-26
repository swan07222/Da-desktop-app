'use strict';

// The tasker's work between the site and Studio: may a shot be downloaded or uploaded, and the checks before an upload (not
// another task's shot, still this person's, passed in Studio). A task's shot into Studio is tostudio.js

const { validId, taskPath } = require('../shared/rules');
const { ApiError } = require('../net/api');
const { NAME_RE, zipStem } = require('../shared/shots');
const { need, said } = require('../shared/helpers');
const { finishVerdict } = require('../transfers/files');
const { createToStudio } = require('./tostudio');

function createWorkFlow(ctx) {
    const { api, studio, send, startUpload } = ctx;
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
        try { row = await api.get(`${taskPath(group, taskId)}/row`); } catch (_) { row = null; }
        if (row && typeof row.claim === 'string' && row.claim && row.claim !== 'mine') {
            throw said(409, 'not-yours', `这个任务已经分给了${row.claimName ? ` ${String(row.claimName).slice(0, 60)} ` : '别人'}，不能再上传。你的工作保留在 Studio 里。`,
                `This task now belongs to ${row.claimName ? String(row.claimName).slice(0, 60) : 'someone else'}, so it cannot be uploaded. Your work stays in Studio.`);
        }
        return row;
    }
    /** The shot a picked ZIP is (its finished ZIP, else a shot named like it): for the Studio check sent with the upload */
    function packageOfFile(file, shots) {
        const stem = zipStem(file);
        return studio.packageOfZip(file, shots) || (NAME_RE.test(stem) && shots.some((x) => x.package === stem) ? stem : '');
    }
    /**
     * What an upload of a picked ZIP needs to know of Studio, from one reading of the shots (every finished ZIP read first).
     * passed: it is the finished ZIP of a shot whose last check passed
     */
    async function pickedZip(file) {
        const shots = (await studio.listVerified()).shots;
        const pkg = packageOfFile(file, shots);
        return { shots, pkg, passed: Boolean(studio.packageOfZip(file, shots)) };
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
        const stem = zipStem(file);
        rightShot(await mayUpload(group, taskId), pkg || (NAME_RE.test(stem) ? stem : ''));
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
        rightShot(await mayUpload(group, taskId), pkg);
        session.throwIfAborted();
        // sent again: an earlier refusal of this ZIP no longer speaks for it
        const site = studio.siteOf(pkg);
        if (site && site.refusedZip) studio.setSite(pkg, { ...site, refusedZip: undefined });
        const expectedZip = shots.find((x) => x.package === pkg)?.zip?.sha256;
        return startUpload(group, taskId, file, async () => {
            const marked = await studio.helper('mark', pkg, 'website', expectedZip);
            if (!marked.ok) throw new Error(marked.en || 'Check the delivery status in Studio.');
            send('studio', { changed: true });
            // the site may still be checking it: refused after all, the mark goes again (transferflow.js asks for the result)
            return async (end) => { if (!finishVerdict(end).good) await takeMarkOff(pkg, expectedZip); };
        }, { ...studio.checkFields(pkg, shots), expectedZip }, () => uploadFromStudio(group, taskId, pkg), pkg);
    }

    /** The site refused this ZIP after all: the shot is not handed in, so the tasker can check and upload it again */
    async function takeMarkOff(pkg, sha) {
        const site = studio.siteOf(pkg);
        if (site) studio.setSite(pkg, { ...site, refusedZip: sha });
        // Studio's own mark too (it stays when Studio holds the shot; site.json then says it for the app)
        await studio.helper('unmark', pkg, sha).catch(() => {});
        send('studio', { changed: true });
    }
    /**
     * At sign-in: is this shot's mark older than the refusal on its task's row? Then the mark is taken off → true. (Up to
     * 1.1.11 a shot was marked as soon as the site had the ZIP, before its checks: such marks are still on people's PCs)
     */
    async function refusedSince(shot, row) {
        // the mark is written in this PC's time, to the minute
        const marked = Date.parse(String(shot.handedIn.at).replace(' ', 'T'));
        if (!shot.zip || !shot.zip.sha256 || !(Date.parse(row.refused.at) >= marked)) return false;
        await takeMarkOff(shot.package, shot.zip.sha256);
        return true;
    }

    /** The ZIP is another shot than the task's (both known): the site would refuse it, but only once all of it was sent */
    function rightShot(row, pkg) {
        if (pkg && row && typeof row.pkg === 'string' && NAME_RE.test(row.pkg) && row.pkg !== pkg) {
            throw said(409, 'other-shot', `这个 ZIP 是镜头 ${pkg}，而这个任务是 ${row.pkg}。请选择对应的 ZIP。`,
                `This ZIP is shot ${pkg}, but the task is ${row.pkg}. Choose the ZIP of this task's shot.`);
        }
    }

    /** A shot of Studio that belongs to another task: never uploaded as this one */
    function otherTask(pkg, taskId, shots) {
        const shot = pkg ? (shots || studio.list().shots).find((x) => x.package === pkg) : null;
        if (shot && shot.site && shot.site.taskId && shot.site.taskId !== taskId) {
            throw said(409, 'other-task', `这个 ZIP 属于另一个任务（${shot.site.code || shot.site.taskId}），不能上传到这里。`,
                `This ZIP belongs to another task (${shot.site.code || shot.site.taskId}), so it cannot be uploaded here.`);
        }
    }

    const org = () => {
        const a = api.account();
        need(a && validId(a.orgId || ''), 'no work group');
        return a.orgId;
    };

    return { org, mayDownload, uncheckedFiles, uploadPicked, uploadFromStudio, refusedSince, otherTask, pickedZip, ...createToStudio(ctx, { org, sameGroup, mayDownload }) };
}

module.exports = { createWorkFlow };
