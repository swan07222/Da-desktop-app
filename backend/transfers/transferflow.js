'use strict';

// Downloads and uploads as transfers (see transfers.js): two at once by default, speed and time left, the PC kept awake, a
// desktop note at the end, downloads cut off resumed at the next sign-in; and picking a file to send

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { sitePath, taskPath, validId } = require('../shared/rules');
const { keepNote } = require('../app/notes');
const { isActive, pct } = require('../shared/shots');
const { ApiError } = require('../net/api');
const { retryable } = require('../net/response');
const { download, uploadResult, uploadTaskFile, fileKey, finishVerdict, partOf, safeName, isStopped } = require('./files');
const { createHistory } = require('./history');
const { createTransfers } = require('./transfers');
const { said, failed, errorText } = require('../shared/helpers');

/** How often the site is asked for a check's result: every 5 s more, up to a minute; for a day at most (a check may take hours) */
const RESULT_STEP_MS = 5000;
const RESULT_MOST_MS = 60_000;
const DAY = 86400e3;
/** A wait that does not keep the app open, and ends early when signal is aborted */
const pause = (ms, signal) => new Promise((resolve) => {
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(undefined); };
    const timer = setTimeout(done, ms);
    timer.unref();
    signal?.addEventListener('abort', done, { once: true });
});

/** The workbench addresses that take a free shot for whoever downloads it; [1]: the shot's own address */
const TAKES = /^(\/[^/?]+\/work\/tasks\/[^/?]+)\/(?:download|package)(?:\?|$)/;

function createTransferFlow(ctx, electron = require('electron'), { resultStep = RESULT_STEP_MS } = {}) {
    const { app, Notification, shell, dialog, powerSaveBlocker } = electron;
    const { api, settings, send, T, icon, notifyOn, lang = () => 'zh' } = ctx;
    // ---------- Transfers (downloads and uploads): two at once by default, speed and time left, the PC kept awake ----------
    const history = createHistory(settings, api);
    let awake = -1;
    const transferList = createTransfers({
        max: settings.get('transferLimit', 2),
        send: (info) => { history.record(info); send('transfer', info); taskbarProgress(); },
        onBusy: (busy) => {
            if (busy && awake < 0) awake = powerSaveBlocker.start('prevent-app-suspension');
            if (!busy && awake >= 0) { powerSaveBlocker.stop(awake); awake = -1; }
            ctx.refreshTray();
        }
    });
    // Taken off the list (one, or all that ended), a failed download is dropped for good: it does not come back at the next
    // sign-in, and its half file goes
    const parts = new Map(); // transfer id → its part file
    const dropPart = (file) => { for (const f of [file, `${file}.json`]) fs.promises.rm(f, { force: true }).catch(() => {}); };
    const clearEnded = transferList.clear;
    transferList.clear = (id = '') => {
        const inUse = new Set([...transferList.values()].filter((x) => isActive(x.info.state)).map((x) => parts.get(x.info.id)));
        for (const { info } of transferList.values()) {
            if (isActive(info.state) || (id && info.id !== id)) continue;
            if (info.pendingKey) forgetPending(info.pendingKey);
            const part = parts.get(info.id);
            if (part && !inUse.has(part)) dropPart(part);
            parts.delete(info.id);
        }
        return clearEnded(id);
    };
    /**
     * A transfer (see transfers.js); its work runs once it has its turn, and frees it when it ends. again(): starts it afresh
     * the same way (for "Retry" on a failed one; kept in memory here, never sent to the window)
     */
    /** @param {string} kind @param {string} name @param {Record<string, any>} [extra] @param {(() => any) | null} [again] */
    function transferStart(kind, name, extra = {}, again = null) {
        return transferList.start(kind, name, extra, { again });
    }
    function taskbarProgress() {
        if (!ctx.win || ctx.win.isDestroyed()) return;
        const running = transferList.list().filter((i) => i.state === 'running' || i.state === 'retry');
        if (!running.length) return ctx.win.setProgressBar(-1);
        const total = running.reduce((n, i) => n + (i.total || 0), 0);
        const got = running.reduce((n, i) => n + (i.received || 0), 0);
        ctx.win.setProgressBar(total ? Math.min(1, got / total) : 2);
    }
    function transferNote(ok, title, body, file) {
        if (!Notification.isSupported() || !notifyOn()) return;
        const n = keepNote(new Notification({ title, body, icon: icon() }));
        n.on('click', () => { if (ok && file) shell.showItemInFolder(file); else ctx.show(); });
        n.show();
    }

    /** May files be made in this folder? Windows only says so when it is tried */
    function writable(dir) {
        const probe = path.join(dir, `.ybtianke-${crypto.randomBytes(4).toString('hex')}`);
        try { fs.writeFileSync(probe, '', { flag: 'wx' }); fs.rmSync(probe, { force: true }); return true; } catch (_) { return false; }
    }
    /** Where downloads go: the folder chosen before, or ask (ask: always ask; '' when the person chose none) */
    async function downloadDir(ask) {
        const kept = settings.get('downloadDir', '');
        if (!ask && kept && fs.existsSync(kept)) return kept;
        const r = await dialog.showOpenDialog(ctx.win, { title: T().chooseFolder, defaultPath: kept || app.getPath('downloads'), properties: ['openDirectory', 'createDirectory'] });
        const dir = r.canceled ? '' : r.filePaths[0] || '';
        if (dir && !writable(dir)) throw said(400, 'not-writable', '不能把文件保存到这个文件夹，请换一个。', 'Files cannot be saved in this folder. Choose another one.');
        if (dir) settings.set('downloadDir', dir);
        return dir;
    }

    /** Stopped by the person or the end of the session, or failed: the transfer says which, and why */
    const endedBadly = (t, err, stopped) => t.update({ state: stopped ? 'stopped' : 'failed', ...(stopped ? { text: '' } : failed(err)) });
    /** What an upload says as it goes, on its transfer (files.js UploadEvents); noSize: the percentage shown when its size is not known */
    const uploadMoves = (t, noSize = 0) => ({
        start: (received, total) => t.update({ received, total, resumed: received > 0, pct: pct(received, total) }),
        progress: (received, total) => t.update({ received, total, state: 'running', text: '', pct: total ? pct(received, total) : noSize }),
        retry: (seconds) => t.update({ state: 'retry', text: String(seconds) }),
        back: () => t.update({ state: 'running', text: '' })
    });
    function uploadEnded(t, err) {
        const stopped = t.signal.aborted || isStopped(err);
        endedBadly(t, err, stopped);
        if (!stopped) transferNote(false, T().uploadFailed, t.info.name);
    }

    /**
     * Download one file into a folder as a transfer; returns its id at once (progress comes as 'transfer' events). It waits for
     * its turn (two at once), and is kept in the settings until it ends, so one cut off by quitting carries on from its part
     * file at the next sign-in (resumePending)
     */
    async function startDownload({ urlPath, name, fallbackName, ask, meta = {} }) {
        const session = api.sessionSignal();
        const dir = await downloadDir(ask);
        session.throwIfAborted();
        if (!dir) return { cancelled: true };
        return runDownload({ urlPath, dir, name, fallbackName, meta });
    }
    function runDownload({ urlPath, dir, name, fallbackName, meta = {}, paused = false, begun = false, key = crypto.randomBytes(6).toString('hex') }) {
        // the same file already coming: not a second transfer on the same .part file
        const going = transferList.going((x) => x.kind === 'down' && x.urlPath === urlPath && x.dir === dir);
        if (going) return { id: going.info.id };
        // tried again: the same address (a new key, so it is remembered for the next sign-in again), into the download folder of now: when
        // the person has changed it since, the half file in the old one goes
        const again = () => {
            forgetPending(key);
            const to = settings.get('downloadDir', '') || dir;
            const half = parts.get(t.id);
            if (to !== dir && half) dropPart(half);
            return runDownload({ urlPath, dir: to, name, fallbackName, meta, begun });
        };
        const taken = TAKES.exec(urlPath)?.[1] || '';
        let left = false; // the shot is no longer this person's
        /**
         * Carried on (after a restart, a sign-in or a pause): the shot may have been given up or run out since, and asking for the
         * file again would take it once more. Only the person takes a shot, never a download that goes on by itself
         */
        async function stillMine(signal) {
            const row = await api.get(`${taken}/row`, { signal });
            signal.throwIfAborted();
            // (downloading an approved shot takes nothing)
            if (row && (row.claim === 'mine' || row.state === 'approved')) return;
            left = true;
            throw said(409, 'not-yours', '这个镜头已经不是你的了，所以没有继续下载。需要的话，请在任务页重新领取。', 'This shot is no longer yours, so the download did not go on. To work on it, take it again on the Tasks page.');
        }
        const t = transferStart('down', name || fallbackName || 'download', { ...meta, pendingKey: key, urlPath, dir, paused, canPause: paused }, again);
        rememberPending(key, { urlPath, dir, name, fallbackName, meta, paused });
        // known before it runs: one cancelled while it waits or is paused after a restart leaves no half file either
        if (name) parts.set(t.id, partOf(api, urlPath, dir, name));
        const fetchFile = (signal) => download(api, {
            path: urlPath, dir, name, fallbackName, signal,
            // the site's name for it: kept, so after a restart the part file is found again
            onName: (n) => {
                if (signal.aborted) return;
                name = n;
                rememberPending(key, { urlPath, dir, name, fallbackName, meta });
                t.update({ name });
            },
            onPart: (p) => { parts.set(t.id, p); },
            onProgress: (received, total) => { begun = true; t.update({ received, total, pct: pct(received, total), state: 'running', text: '' }); },
            onRetry: (seconds) => t.update({ state: 'retry', text: String(seconds), resumes: true })
        });
        t.run(async (signal) => {
            if (taken && begun) await stillMine(signal);
            return fetchFile(signal);
        }).then((file) => {
            parts.delete(t.id);
            if (!transferList.get(t.id)) { keepOnStop.delete(t.id); return; }
            forgetPending(key);
            t.update({ state: 'done', pct: 100, path: file, name: path.basename(file) });
            transferNote(true, T().downloaded, path.basename(file), file);
        }, (err) => {
            const stopped = t.signal.aborted || isStopped(err);
            // stopped because the session ended (not by the person): kept, and carried on at this account's next sign-in
            const kept = keepOnStop.delete(t.id);
            // stopped by the person: forgotten; cut off by quitting or by the network: tried again at the next sign-in
            if (!kept && (stopped || !(err instanceof ApiError && err.status === 0))) forgetPending(key);
            // stopped by the person: the half file goes too
            const part = parts.get(t.id);
            if (stopped) parts.delete(t.id);
            if (((stopped && !kept) || left) && part) dropPart(part);
            endedBadly(t, err, stopped);
            if (!stopped) transferNote(false, T().downloadFailed, `${t.info.name}: ${errorText(err, lang())}`);
        }).catch(() => { /* recorded on the transfer above */ }).finally(() => t.done());
        return { id: t.id };
    }
    // downloads stopped by sign-out: their part and entry are kept for the same account's next sign-in
    const keepOnStop = new Set();
    function stopForSignOut() {
        for (const x of transferList.values()) {
            if (x.info.kind === 'down' && x.info.pendingKey && isActive(x.info.state)) keepOnStop.add(x.info.id);
        }
        transferList.reset();
        taskbarProgress();
    }
    /** The downloads to carry on, by key (anything else found in the settings counts as none: it must not stop a sign-in) */
    const pendingNow = () => {
        const all = settings.get('pendingDownloads', {});
        return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
    };
    const accountId = () => { try { const a = api.account(); return a && a.id ? String(a.id) : ''; } catch (_) { return ''; } };
    function rememberPending(key, v) {
        const all = pendingNow();
        all[key] = { ...v, site: settings.site(), account: accountId(), at: Date.now() };
        settings.set('pendingDownloads', all);
    }
    function pauseTransfer(id, paused) {
        if (!transferList.pause(id, paused)) return false;
        const key = transferList.get(id).info.pendingKey;
        const all = pendingNow();
        if (key && all[key]) {
            all[key].paused = paused;
            settings.set('pendingDownloads', all);
        }
        return true;
    }
    function forgetPending(key) {
        const all = pendingNow();
        if (!all[key]) return;
        delete all[key];
        settings.set('pendingDownloads', all);
    }
    // Older entries have an account but no site. Bind them before the user can switch sites.
    const legacy = pendingNow();
    let migrated = false;
    for (const entry of Object.values(legacy)) {
        if (entry?.account && !entry.site) { entry.site = settings.site(); migrated = true; }
    }
    if (migrated) settings.set('pendingDownloads', legacy);

    /** Downloads cut off last time (quit, crash, the network): on again from their part files, at most a week old */
    function resumePending() {
        const all = pendingNow();
        for (const [key, v] of Object.entries(all)) {
            // into Studio (tostudio.js), or a file into a folder
            const toStudio = v?.studio === true;
            const whole = toStudio ? validId(v.taskId) && validId(v.group) : sitePath('file', String(v?.urlPath || '')) && typeof v.dir === 'string';
            if (!v?.account || !v.site || !whole || !(Date.now() - Number(v.at) < 7 * 86400e3)) {
                forgetPending(key);
                continue;
            }
            if (v.account !== accountId() || v.site !== settings.site() || (!toStudio && !fs.existsSync(v.dir))) continue;
            if ([...transferList.values()].some((t) => t.info.pendingKey === key)) continue;
            if (toStudio) {
                ctx.resumeToStudio?.(v, key);
                continue;
            }
            runDownload({ paused: v.paused === true, urlPath: v.urlPath, dir: v.dir, name: v.name ? safeName(String(v.name), 'download') : '', fallbackName: safeName(String(v.fallbackName || ''), 'download'), meta: { ...(v.meta || {}), resumed: true }, begun: true, key });
        }
    }

    /**
     * Upload a finished ZIP in pieces as a transfer; after(): once the site took it (it may answer a function: called with the
     * result of the site's check, { state, ok, text }, once there is one); again(): the whole way it was started,
     * its checks included (see uploadPicked, uploadFromStudio), for "Retry"; base: the task's address the upload goes under (the
     * workbench's, or a review desk's for a leader's own fix)
     */
    function startUpload(group, taskId, file, after = /** @returns {Promise<any>} */ async () => {}, fields = {}, again = null, studioPackage = '', base = taskPath(group, taskId)) {
        if (transferList.going((x) => x.taskId === taskId && x.kind === 'up')) throw said(409, 'already-uploading', '这个镜头正在上传。', 'This shot is being uploaded already.');
        const original = fs.statSync(file, { throwIfNoEntry: false });
        if (!original?.isFile()) throw said(404, 'no-file', '要上传的 ZIP 已经不在了，请重新选择。', 'The ZIP to upload is not there any more: choose it again.');
        let uploadId = '';
        const t = transferStart('up', path.basename(file), { taskId, studioPackage, ...(fields.unchecked ? { unchecked: true } : {}) }, again);
        t.run((signal, finishing) => uploadResult(api, {
            org: group, taskId, base, file, signal, fields, original,
            on: {
                ...uploadMoves(t, 99),
                finishing,
                session: (id) => { uploadId = id; }
            }
        })).then(async (end) => {
            if (!transferList.get(t.id)) return;
            const v = finishVerdict(end);
            t.update({ state: v.good ? 'done' : 'failed', pct: 100, result: { ...end, ...v }, text: v.waiting ? '' : end.text });
            transferNote(v.good, v.good ? T().uploaded : T().uploadFailed, t.info.name);
            if (!v.good) return;
            // what comes after (the upload mark in Studio): the site has the ZIP, so the upload stays done; what failed is
            // said on it (afterFailed), never an unhandled rejection
            let checked = null;
            try { checked = await after(); } catch (err) { const { text, hint } = failed(err); t.update({ afterFailed: true, text, hint }); }
            // the site still checks the ZIP and may refuse it: the row says so then, and so does what after() answered (not
            // awaited here: the transfer's place is free for the next one)
            if (v.waiting) void checkEnded(t, { base, uploadId }, typeof checked === 'function' ? checked : () => {});
        }, (err) => {
            uploadEnded(t, err);
        }).catch(() => { /* recorded on the transfer above */ }).finally(() => t.done());
        return { id: t.id };
    }

    /**
     * A file for a general project's task, or from a client (files.js uploadTaskFile), as a transfer. The window finds its row by
     * into and fileKey, and hands the file in by the id the site gave it (uploadId, once all of it arrived)
     */
    function startTaskFile(into, file) {
        const going = transferList.going((x, t) => x.into === into && x.fileKey === fileKey(file) && !t.ctrl.signal.aborted);
        if (going) return { id: going.info.id };
        const t = transferStart('up', path.basename(file), { into, fileKey: fileKey(file) }, () => startTaskFile(into, file));
        t.run((signal) => uploadTaskFile(api, {
            into, file, signal, on: uploadMoves(t)
        })).then((uploadId) => t.update({ state: 'done', pct: 100, text: '', uploadId }), (err) => {
            uploadEnded(t, err);
        }).catch(() => { /* recorded on the transfer above */ }).finally(() => t.done());
        return { id: t.id };
    }

    /**
     * The site's check of an upload it took: asked until it has an answer, or there is none to come (signed out, the upload is
     * gone, a day). One it refused becomes a failed transfer. checked(end): { state, ok, text }, whichever way it ended
     */
    async function checkEnded(t, { base, uploadId }, checked) {
        const session = api.sessionSignal?.();
        const until = Date.now() + DAY;
        for (let n = 1; uploadId && Date.now() < until; n++) {
            await pause(Math.min(RESULT_MOST_MS, resultStep * n), session);
            if (session?.aborted) return;
            let r;
            try { r = await api.get(`${base}/uploads/${encodeURIComponent(uploadId)}`, { states: true }); } catch (err) {
                if (!(err instanceof ApiError) || !retryable(err.status)) return;
            }
            if (session?.aborted) return;
            if (r?.state !== 'done' && r?.state !== 'failed') continue;
            const end = { state: r.state, ok: Boolean(r.ok), text: String(r.text || '') };
            const v = finishVerdict(end);
            const listed = Boolean(transferList.get(t.id)); // (cleared from the list meanwhile: only checked() is told)
            t.update({ state: v.good ? 'done' : 'failed', result: { ...end, ...v }, ...(v.good ? {} : { text: end.text }) });
            if (!v.good && listed) transferNote(false, T().uploadFailed, t.info.name);
            try { await checked(end); } catch (err) { ctx.log?.write('upload-check', err); }
            return;
        }
    }

    /** The files picked in the system's dialog ([]: none) */
    async function pickFiles({ zip = false, many = false } = {}) {
        const r = await dialog.showOpenDialog(ctx.win, {
            title: zip ? T().chooseZip : T().chooseFile, properties: many ? ['openFile', 'multiSelections'] : ['openFile'],
            filters: zip ? [{ name: T().zip, extensions: ['zip'] }] : [{ name: T().allFiles, extensions: ['*'] }]
        });
        return r.canceled ? [] : r.filePaths;
    }
    const pickFile = async (o = {}) => (await pickFiles(o))[0] || '';

    return { downloadDir, transferList, transferHistory: history, pauseTransfer, transferStart, transferNote, startDownload, runDownload, rememberPending, forgetPending, resumePending, stopForSignOut, startUpload, startTaskFile, pickFile, pickFiles };
}

module.exports = { createTransferFlow };
