// @ts-check
'use strict';

// The window asks: work.* (the tasker's tasks: tabs, take/release, download, upload, into and out of Studio)

const { validId, taskPath } = require('../shared/rules');
const { ApiError } = require('../net/api');
const { safeName, fileKey } = require('../transfers/files');
const { checkUploadPath } = require('../net/upload');
const { errorAnswer } = require('../app/guard');
const { NAME_RE } = require('../shared/shots');

const TABS = { todo: '', fix: '/fix', review: '/review', approved: '/approved', final: '/final' };

module.exports = (ctx) => {
    const { api, org, mayDownload, startDownload, uploadByHand, uploadFromStudio, withdraw, toStudio, need, str, grants, startTaskFile } = ctx;
    return {
        /** One tab of the tasker's workbench (the site's page as data): { props: { tabs, rows, paged, summary, … } } */
        'work.page': (tab, pageNo) => {
            need(Object.hasOwn(TABS, tab));
            const q = tab === 'approved' && Number(pageNo) > 1 ? `?page=${Math.floor(pageNo)}` : '';
            return api.page(`/${encodeURIComponent(org())}/work${TABS[tab]}${q}`);
        },
        /** take; or give up one's own: release (back to the group) or abandon (a returned one, to the people who repair) */
        'work.claim': (taskId, action) => {
            need(validId(taskId) && ['take', 'release', 'abandon'].includes(action));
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
         * Pick the finished ZIP and upload it in pieces; progress and the result come as 'transfer' events. A question comes first as
         * { ask, token, name, zh, en }, and nothing is uploaded yet: 'unchecked' (Studio's check has not passed this ZIP) or 'take' (nobody
         * holds the task: uploading takes it). The window asks, and work.upload(taskId, { confirm: token }) goes on after a yes
         */
        'work.upload': async (taskId, o) => {
            need(validId(taskId));
            return uploadByHand(org(), taskId, o && typeof o === 'object' ? o : {});
        },
        /**
         * A file the person gave the window (picked, dropped), sent in pieces for a general project's task (into: its id) or from a client to
         * their project (into: 'client:<id>'): { id, key } of the transfer; how far it is comes as 'transfer' events with this into and
         * key (fileKey), and at the end the uploadId it is handed in by
         */
        'work.sendFile': (into, file) => {
            need(validId(into) && !into.startsWith('add:'));
            const at = checkUploadPath(file, grants, Number.MAX_SAFE_INTEGER);
            return { ...startTaskFile(into, at.path), key: fileKey(at.path) };
        },
        /** Take an upload back from review: { ok, message } (the task is to do, or to fix, again; its clock went on) */
        'work.withdraw': async (taskId, submission) => {
            need(validId(taskId) && validId(submission));
            return withdraw(org(), taskId, submission);
        },

        /**
         * Download a shot into Studio and open it there, editable: the task ZIP into jobs/, unpacked by Studio's own rules, and
         * jobs/<package>/work/site.json { taskId, org, code, downloadedAt } so the app knows which task the shot is (upload,
         * the live situation). A shot of this task already in Studio is opened as it is (no second download over its work), a returned
         * one with the reviewer's words; an offline shot of the same name is linked to the task instead of downloaded. The ZIP: a returned
         * shot's own upload (/download), one's own upload that waits for review (/result), else the task's own (/download: its
         * video in Studio's layout; the Blender file is added on this PC, studio.addBlend). Downloading takes a free task; { take: true }: also when the shot is here already
         */
        'work.toStudio': async (taskId, name, code, o) => {
            need(validId(taskId));
            return toStudio(taskId, name, code, { take: Boolean(o && o.take) });
        },
        /**
         * "Download all my to-do tasks" into Studio: [{ taskId, name?, code? }] (at most 50), two at a time, not opened. One the
         * site refuses does not stop the others → { ids, failed: [{ taskId, name, and why, as a refused call says it }] }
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
                    failed.push({ taskId: String(x.taskId), name: str(x.code, 100) || str(x.name, 200), ...errorAnswer(err).error });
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
        /**
         * Upload a shot's passed ZIP from Studio's finished folder (the same pieces as work.upload), then Studio's upload mark.
         * { ask: 'take', zh, en }: nobody holds the task; { take: true } goes on after a yes
         */
        'work.fromStudio': async (taskId, pkg, o) => {
            need(validId(taskId) && NAME_RE.test(String(pkg || '')));
            return uploadFromStudio(org(), taskId, String(pkg), { take: Boolean(o && o.take) });
        },
    };
};
