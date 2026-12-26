// @ts-check
'use strict';

// The window asks: work.* (the tasker's tasks: tabs, take/release, download, upload, into and out of Studio)

const crypto = require('crypto');
const path = require('path');
const { validId, taskPath } = require('../shared/rules');
const { ApiError } = require('../net/api');
const { safeName } = require('../transfers/files');
const { NAME_RE } = require('../shared/shots');

const TABS = { todo: '', fix: '/fix', review: '/review', approved: '/approved', final: '/final' };

module.exports = (ctx) => {
    const { api, org, mayDownload, startDownload, pickFile, uncheckedFiles, uploadPicked, uploadFromStudio, otherTask, pickedZip, toStudio, need, str, said } = ctx;
    return {
        /** One tab of the tasker's workbench (the site's page as data): { props: { tabs, rows, paged, summary, … } } */
        'work.page': (tab, pageNo) => {
            need(Object.hasOwn(TABS, tab));
            const q = tab === 'approved' && Number(pageNo) > 1 ? `?page=${Math.floor(pageNo)}` : '';
            return api.page(`/${encodeURIComponent(org())}/work${TABS[tab]}${q}`);
        },
        /** take | release */
        'work.claim': (taskId, action) => {
            need(validId(taskId) && (action === 'take' || action === 'release'));
            const form = new URLSearchParams({ action });
            return api.form(`${taskPath(org(), taskId)}/claim`, form);
        },
        /** Download a shot's ZIP (downloading claims a free shot, as on the site): asks the site first whether it may */
        'work.download': async (taskId, name, ask) => {
            need(validId(taskId));
            const base = taskPath(org(), taskId);
            await mayDownload(base);
            return startDownload({ urlPath: `${base}/download`, name: '', fallbackName: safeName(str(name, 200), `${taskId}.zip`), ask: Boolean(ask), meta: { taskId } });
        },
        /**
         * Pick the finished ZIP and upload it in pieces; progress and the result come as 'transfer' events. A ZIP Studio's check
         * has not passed is not uploaded at once: the answer is { unchecked: true, token, name, zh, en } and the window asks
         * the tasker; work.upload(taskId, { confirm: token }) then uploads it, marked "not checked"
         */
        'work.upload': async (taskId, o) => {
            need(validId(taskId));
            const session = api.sessionSignal();
            const group = org();
            if (o && typeof o === 'object' && typeof o.confirm === 'string') {
                const file = uncheckedFiles.get(o.confirm);
                if (!file) throw said(409, 'expired', '等待太久了，请重新选择 ZIP。', 'That took too long: choose the ZIP again.');
                uncheckedFiles.delete(o.confirm);
                return uploadPicked(group, taskId, file, { unchecked: true });
            }
            const file = await pickFile({ zip: true });
            session.throwIfAborted();
            if (!file) return { cancelled: true };
            // one reading of Studio's shots for every check of this pick, every finished ZIP read first
            const { shots, pkg, passed } = await pickedZip(file);
            session.throwIfAborted();
            otherTask(pkg, taskId, shots);
            if (!passed) {
                const token = crypto.randomBytes(12).toString('hex');
                uncheckedFiles.set(token, file);
                const timer = setTimeout(() => uncheckedFiles.delete(token), 10 * 60e3);
                if (timer.unref) timer.unref();
                return {
                    unchecked: true, token, name: path.basename(file),
                    zh: '这个 ZIP 没有通过 Studio 的检查。确定要上传未检查的文件吗？审核人员会看到“未检查”标记。',
                    en: 'This ZIP has not passed the check in Studio. Upload it unchecked anyway? Reviewers will see a "not checked" mark.'
                };
            }
            return uploadPicked(group, taskId, file);
        },

        /**
         * Download a shot into Studio and open it there, editable: the task ZIP into jobs/, unpacked by Studio's own rules, and
         * jobs/<package>/work/site.json { taskId, org, code, downloadedAt } so the app knows which task the shot is (upload,
         * the live situation). A shot of this task already in Studio is opened as it is (no second download over its work);
         * an offline shot of the same name is linked to the task instead of downloaded. The ZIP: a rejected or returned shot's
         * own upload (/download), else the client's pack with its Blender file (/package), else the starter ZIP (/download)
         */
        'work.toStudio': async (taskId, name, code) => {
            need(validId(taskId));
            return toStudio(taskId, name, code);
        },
        /**
         * "Download all my to-do tasks" into Studio: [{ taskId, name?, code? }] (at most 50), two at a time, not opened. One the
         * site refuses does not stop the others → { ids, failed: [{ taskId, name, code: the error's, zh, en }] }
         */
        'work.toStudioAll': async (list) => {
            need(Array.isArray(list) && list.length && list.length <= 50 && list.every((x) => x && validId(String(x.taskId || ''))));
            const ids = [];
            const failed = [];
            let offline = null;
            const session = api.sessionSignal();
            for (const x of list) {
                session.throwIfAborted();
                try {
                    if (offline) throw offline;
                    ids.push((await toStudio(String(x.taskId), x.name, x.code, { open: false })).id);
                } catch (err) {
                    // signed out: nothing more is asked in the old session's name
                    session.throwIfAborted();
                    // the site cannot be reached: the rest would each wait for the same answer
                    if (err instanceof ApiError && err.status === 0) offline = err;
                    const words = String((err && err.message) || 'error');
                    failed.push({ taskId: String(x.taskId), name: str(x.code, 100) || str(x.name, 200), code: String((err && err.code) || ''), zh: (err && err.zh) || words, en: (err && err.en) || words });
                }
            }
            return { ids, failed };
        },
        /** A task's download size in bytes before downloading: { size (null when the site does not say), exact (false: about) } */
        'work.size': async (taskId) => {
            need(validId(taskId));
            const base = taskPath(org(), taskId);
            // the site's can-download.json says { size, exact } (the row's size can be 0)
            let size = null;
            let exact = false;
            try {
                const c = await api.get(`${base}/can-download.json`);
                if (Number(c && c.size) > 0) { size = Number(c.size); exact = c.exact !== false; }
            } catch (_) { /* below */ }
            if (size === null) {
                try { const row = await api.get(`${base}/row`); if (Number(row && row.size) > 0) size = Number(row.size); } catch (_) { /* unknown */ }
            }
            return { size, exact };
        },
        /** Upload a shot's passed ZIP from Studio's finished folder (the same pieces as work.upload), then Studio's upload mark */
        'work.fromStudio': async (taskId, pkg) => {
            need(validId(taskId) && NAME_RE.test(String(pkg || '')));
            return uploadFromStudio(org(), taskId, String(pkg));
        },
    };
};
