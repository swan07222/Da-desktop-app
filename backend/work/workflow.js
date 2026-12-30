'use strict';

// The tasker's work between the site and Studio: may a shot be downloaded or uploaded, the questions and checks before an upload
// (not another task's shot, still this person's, passed in Studio, not sent before), and what is noted down here about a ZIP the
// site took, refused or gave back. A task's shot into Studio is tostudio.js

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { validId, taskPath, teamTaskPath } = require('../shared/rules');
const { ApiError } = require('../net/api');
const { NAME_RE, zipStem } = require('../shared/shots');
const { sha256File } = require('../shared/fsutil');
const { need, said } = require('../shared/helpers');
const { finishVerdict } = require('../transfers/files');
const { createToStudio } = require('./tostudio');

/** How long a picked ZIP waits for the person's answer to a question about it */
const ANSWER_MS = 10 * 60e3;

function createWorkFlow(ctx) {
    const { api, studio, send, startUpload } = ctx;
    /**
     * Ask the site whether a shot may be downloaded (it answers why not) → its answer: { kind, size, version?, sha256? }. Its "the
     * source clip is missing" (404, gone: false) is not the last word: a shot with only the client's pack still downloads, and the
     * download itself says when it cannot (→ {})
     */
    async function mayDownload(base) {
        try {
            return await api.get(`${base}/can-download.json`) || {};
        } catch (e) {
            if (!(e instanceof ApiError && e.status === 404 && e.data && e.data.gone === false)) throw e;
            return {};
        }
    }
    /** The task as the site has it now; null when it does not say (offline, no longer listed) */
    const rowOf = async (group, taskId) => { try { return await api.get(`${taskPath(group, taskId)}/row`) || null; } catch (_) { return null; } };

    /**
     * Before an upload: is the task still this person's, and is this ZIP not there already? A task given to someone else while it was
     * open in Studio keeps its work in Studio, but is not uploaded. One nobody holds any more (its time ran out, or it was given
     * back) is taken by the upload itself, so that is asked first: → { ask: 'take', zh, en }, else null; take: the person said yes.
     * row null: the site then decides
     */
    async function mayUpload(row, file, { sha = '', take = false } = {}) {
        if (!row) return null;
        if (row.claim === 'other') {
            throw said(409, 'not-yours', `这个任务已经分给了${row.claimName ? ` ${String(row.claimName).slice(0, 60)}` : '别人'}，不能再上传。你的工作保留在 Studio 里。`,
                `This task now belongs to ${row.claimName ? String(row.claimName).slice(0, 60) : 'someone else'}, so it cannot be uploaded. Your work stays in Studio.`);
        }
        if (row.state === 'approved' || row.state === 'final') {
            throw said(409, 'approved', '这个任务已经通过，不用再上传。', 'This task is approved already: there is nothing more to upload.');
        }
        await sentAlready(row, file, sha);
        if (row.claim !== 'none' || take) return null;
        return {
            ask: 'take',
            zh: '现在没有人在做这个任务。上传时会由你领取。如果你之前领取过、时间已经用完，这次报酬减半。要上传吗？',
            en: 'Nobody holds this task now. Uploading takes it for you. If you had it before and your time ran out, it now pays half. Upload it?'
        };
    }
    /** This very ZIP is what the task has now, waiting for review or returned: sent again, it would only be returned again */
    async function sentAlready(row, file, sha) {
        const sub = row.sub || {};
        if (!/^[0-9a-f]{64}$/.test(String(sub.sha || ''))) return;
        if (!sha) {
            const size = fs.statSync(file, { throwIfNoEntry: false })?.size;
            if (Number(sub.size) > 0 && Number(sub.size) !== size) return;
            sha = await sha256File(file);
        }
        if (sha !== sub.sha) return;
        throw row.state === 'fix'
            ? said(409, 'same-zip', '这就是被退回的那个 ZIP。请先在 Studio 里修改，检查通过后再上传。', 'This is the very ZIP that was returned. Fix the shot in Studio and check it again, then upload it.')
            : said(409, 'same-zip', '这个 ZIP 已经上传，正在等待检视。', 'This ZIP is uploaded already and waits for review.');
    }
    /** Asked again by "Retry": the question was for the person who started it, and their answer may no longer be right */
    async function retried(upload) {
        const out = await upload();
        if (out && out.ask) throw said(409, 'not-taken', '这个任务已经不在你名下。请在任务里重新上传。', 'This task is no longer yours. Upload the ZIP from the task again.');
        return out;
    }

    /** What an upload of a picked ZIP needs to know of Studio, from one reading of the shots (every finished ZIP read first) → { shots, pkg: the shot it is, passed: it is that shot's ZIP from Studio (or a copy of it) } */
    async function pickedZip(file) {
        const shots = (await studio.listVerified()).shots;
        const same = await studio.packageOfZip(file, shots);
        const stem = zipStem(file);
        return { shots, pkg: same || (NAME_RE.test(stem) && shots.some((x) => x.package === stem) ? stem : ''), passed: Boolean(same) };
    }
    const uncheckedFiles = new Map(); // token → { file, taskId, unchecked, take }: picked ZIPs waiting for an answer
    /** A retry (upload, download into Studio) in the same work group only (signed in to another one since: the task is not there) */
    function sameGroup(group) {
        if (org() !== group) throw said(409, 'other-group', '你已经换了工作组，这个传输不能再重试。', 'You are in another work group now, so this transfer cannot be tried again.');
    }

    /**
     * Upload a ZIP of the person's own choice for a task: work.upload and transfer.recover. o.confirm: the token of a question
     * answered yes; without one a file is picked. → { id } | { cancelled } | { ask: 'unchecked' | 'take', token, name, zh, en }: the
     * window asks, and calls again with { confirm: token }
     */
    async function uploadByHand(group, taskId, o = {}) {
        const session = api.sessionSignal();
        let picked;
        if (typeof o.confirm === 'string') {
            picked = uncheckedFiles.get(o.confirm);
            if (!picked || picked.taskId !== taskId) throw said(409, 'expired', '等待太久了，请重新选择 ZIP。', 'That took too long: choose the ZIP again.');
            uncheckedFiles.delete(o.confirm);
            picked = { ...picked, [picked.asked]: true };
        } else {
            const file = await ctx.pickFile({ zip: true });
            session.throwIfAborted();
            if (!file) return { cancelled: true };
            picked = { file, taskId, unchecked: false, take: false };
        }
        const out = await uploadPicked(group, taskId, picked.file, { ...picked, ask: true });
        if (!out.ask) return out;
        const token = crypto.randomBytes(12).toString('hex');
        uncheckedFiles.set(token, { ...picked, asked: out.ask });
        const timer = setTimeout(() => uncheckedFiles.delete(token), ANSWER_MS);
        if (timer.unref) timer.unref();
        return { ...out, token, name: path.basename(picked.file), ...(out.ask === 'unchecked' ? { unchecked: true } : {}) };
    }
    /**
     * Upload a picked ZIP for a task, after its checks: not another task's shot, still this person's task, and (unless the
     * tasker said "upload it unchecked") passed in Studio. ask: a question comes back as { ask }, else it is an error. Retry
     * runs this again, checks and all
     */
    async function uploadPicked(group, taskId, file, { unchecked = false, take = false, ask = false } = {}) {
        const session = api.sessionSignal();
        sameGroup(group);
        const { shots, pkg, passed } = await pickedZip(file);
        session.throwIfAborted();
        otherTask(pkg, taskId, shots);
        if (!passed && !unchecked) {
            if (ask) {
                return {
                    ask: 'unchecked',
                    zh: '这个 ZIP 没有通过 Studio 的检查。确定要上传未检查的文件吗？检视员会看到“未检查”标记。',
                    en: 'This ZIP has not passed the check in Studio. Upload it unchecked anyway? Reviewers will see a "not checked" mark.'
                };
            }
            throw said(409, 'unchecked', '这个 ZIP 已经不是通过 Studio 检查的那个了，请在任务里重新上传。', 'This ZIP is no longer the one that passed the check in Studio: upload it again from the task.');
        }
        const row = await rowOf(group, taskId);
        session.throwIfAborted();
        rightShot(row, pkg, zipStem(file));
        const sha = passed ? shots.find((x) => x.package === pkg).zip.sha256 : '';
        const question = await mayUpload(row, file, { sha, take });
        session.throwIfAborted();
        if (question) return question;
        const again = () => retried(() => uploadPicked(group, taskId, file, { unchecked, take }));
        // Studio's own ZIP: the same as from the button on the shot. Another one: nothing Studio said is about this file
        if (passed) return sendZip(group, taskId, file, { pkg, sha, shots, again, row });
        return startUpload(group, taskId, file, undefined, { unchecked: true, studioOutcome: 'unchecked' }, again);
    }
    /**
     * Upload a shot's passed ZIP from Studio's finished folder, after the same checks; then Studio's upload mark. A shot a team
     * leader took from review to fix goes back to the review desk it came from. → { id } | { ask: 'take', … }. Retry runs this again
     */
    async function uploadFromStudio(group, taskId, pkg, { take = false } = {}) {
        const session = api.sessionSignal();
        sameGroup(group);
        const shots = (await studio.listVerified()).shots;
        otherTask(pkg, taskId, shots);
        const file = studio.finishedZip(pkg, shots);
        // (it is there and passed: another program holds it, and checking the shot again would not help)
        if (shots.some((x) => x.package === pkg && x.zip && x.zip.verifying)) throw said(409, 'zip-unread', '暂时无法读取这个镜头的 ZIP，可能有别的程序正在使用它。请稍等一下，再试一次。', 'The ZIP of this shot cannot be read right now: another program may be using it. Wait a moment, then try again.');
        if (!file) throw said(409, 'no-zip', '这个镜头在 Studio 里还没有通过检查的 ZIP，请先在 Studio 里检查。', 'This shot has no passed ZIP in Studio yet: check it in Studio first.');
        session.throwIfAborted();
        const shot = shots.find((x) => x.package === pkg);
        const sha = shot.zip.sha256;
        const again = () => retried(() => uploadFromStudio(group, taskId, pkg, { take }));
        const desk = shot.site ? shot.site.desk : '';
        if (desk) {
            if (desk !== 'team') throw said(409, 'no-desk-upload', '这个镜头是从项目检视打开的，那里不能上传修改。请把它退回给制作人员。', 'This shot was opened from project review, which takes no fixed files. Return it to the person who made it.');
            if (shot.handedIn) throw said(409, 'same-zip', '这个 ZIP 已经交出去了。', 'This ZIP was handed in already.');
            return sendZip(group, taskId, file, { pkg, sha, shots, again, base: teamTaskPath(taskId) });
        }
        const row = await rowOf(group, taskId);
        session.throwIfAborted();
        rightShot(row, pkg);
        const question = await mayUpload(row, file, { sha, take });
        session.throwIfAborted();
        return question || sendZip(group, taskId, file, { pkg, sha, shots, again, row });
    }
    /**
     * The finished ZIP of a shot of Studio on its way, and noted as handed in once the site has it
     * @param {string} group @param {string} taskId @param {string} file
     * @param {{ pkg: string, sha: string, shots: any[], again: () => any, row?: any, base?: string }} o
     */
    function sendZip(group, taskId, file, { pkg, sha, shots, again, row = null, base = '' }) {
        return startUpload(group, taskId, file, async () => {
            // sent by hand from the task: the shot is that task's, so a return finds it here
            if (!studio.siteOf(pkg) && row && row.pkg === pkg) {
                studio.setSite(pkg, { taskId, org: group, code: String(row.code || ''), downloadedAt: '', linkedAt: new Date().toISOString() });
            }
            // an earlier refusal of this very ZIP no longer speaks for it. Studio's own mark may have to wait (Studio holds the
            // shot, or is not there): it is written when Studio closes (shotlist.js applyMarks)
            studio.noteSent(pkg, sha);
            await studio.helper('mark', pkg, 'website', sha).catch(() => {});
            send('studio', { changed: true });
            // the site may still be checking it: refused after all, the mark goes again (transferflow.js asks for the result)
            return async (end) => { if (!finishVerdict(end).good) await takeMarkOff(pkg, sha, 'refusedZip'); };
        }, { ...studio.checkFields(pkg, shots), expectedZip: sha }, again, pkg, ...(base ? [base] : []));
    }

    /** This ZIP does not count as handed in after all: refused by the site's checks ('refusedZip'), or taken back ('takenBack') */
    async function takeMarkOff(pkg, sha, as) {
        studio.noteNotSent(pkg, sha, as);
        // Studio's own mark too (it stays when Studio holds the shot, until Studio closes; site.json then says it for the app)
        await studio.helper('unmark', pkg, sha).catch(() => {});
        send('studio', { changed: true });
    }
    /**
     * At sign-in: is this shot's mark older than a refusal of the site's checks on its task's row, or than the tasker taking the
     * upload back? Then the mark is taken off → 'refused' | 'takenBack' | ''. (The app was closed then, it was done on the website,
     * or an app up to 1.1.11 marked the shot before the checks)
     */
    async function markOutdated(shot, row) {
        const sha = shot.zip && shot.zip.sha256;
        // what the task has now is this ZIP: it was sent (again) since
        if (!sha || !shot.handedIn || (row.sub && row.sub.sha === sha)) return '';
        // the mark is written in this PC's time, to the minute
        const marked = Date.parse(String(shot.handedIn.at).replace(' ', 'T'));
        const since = (at) => Date.parse(at || '') >= marked;
        const back = ((row.history && row.history.revisions) || []).some((r) => r && since(r.withdrawnAt));
        const why = row.refused && since(row.refused.at) ? 'refused' : back ? 'takenBack' : '';
        if (why) await takeMarkOff(shot.package, sha, why === 'refused' ? 'refusedZip' : 'takenBack');
        return why;
    }
    /** Take an upload back from review → { ok, message }. The claim and its clock go on, and its ZIP is no longer handed in */
    async function withdraw(group, taskId, submission) {
        const row = await rowOf(group, taskId);
        const out = await api.form(`${taskPath(group, taskId)}/withdraw`, new URLSearchParams({ submission }));
        if (!out.ok) return out;
        const shot = (await studio.listVerified()).shots.find((x) => x.zip && x.site && x.site.taskId === taskId && (!x.site.org || x.site.org === group));
        const sha = (row && row.sub && row.sub.sha) || (shot && shot.zip.sha256) || '';
        if (shot && sha === shot.zip.sha256) await takeMarkOff(shot.package, sha, 'takenBack');
        return out;
    }

    /**
     * The ZIP is another shot than the task's: the site would refuse it, but only once all of it was sent. name: what a picked file is
     * called. It counts only when it names a shot of the same project: "final-2.zip" is just a name
     */
    function rightShot(row, pkg, name = '') {
        const own = row && typeof row.pkg === 'string' && NAME_RE.test(row.pkg) ? row.pkg : '';
        const project = own.includes('_') ? own.slice(0, own.indexOf('_') + 1) : '';
        const is = pkg || (project && NAME_RE.test(name) && name.startsWith(project) ? name : '');
        if (own && is && own !== is) {
            throw said(409, 'other-shot', `这个 ZIP 是镜头 ${is}，而这个任务是 ${own}。请选择对应的 ZIP。`,
                `This ZIP is shot ${is}, but the task is ${own}. Choose the ZIP of this task's shot.`);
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

    return {
        org, mayDownload, uncheckedFiles, uploadByHand, uploadPicked, uploadFromStudio, markOutdated, withdraw,
        ...createToStudio(ctx, { org, sameGroup, mayDownload })
    };
}

module.exports = { createWorkFlow };
