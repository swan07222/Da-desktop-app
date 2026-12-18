'use strict';

// Downloads and uploads as transfers (see transfers.js): at most two at once, speed and time left, the PC kept awake, a
// desktop note at the end, downloads cut off resumed at the next sign-in; and picking a file to send

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, Notification, shell, dialog, powerSaveBlocker } = require('electron');
const { sitePath } = require('../shared/rules');
const { keepNote } = require('../app/notes');
const { isActive, pct } = require('../shared/shots');
const { ApiError } = require('../net/api');
const { download, uploadResult, finishVerdict, safeName, Stopped, PieceError } = require('./files');
const { createTransfers } = require('./transfers');
const { hintOf } = require('../shared/hints');
const { need, failed, errorText } = require('../shared/helpers');

function createTransferFlow(ctx) {
    const { api, settings, send, T, icon, notifyOn } = ctx;
    // ---------- Transfers (downloads and uploads): at most two at once, speed and time left, the PC kept awake ----------
    let awake = -1;
    const transferList = createTransfers({
        send: (info) => { send('transfer', info); taskbarProgress(); },
        onBusy: (busy) => {
            if (busy && awake < 0) awake = powerSaveBlocker.start('prevent-app-suspension');
            if (!busy && awake >= 0) { powerSaveBlocker.stop(awake); awake = -1; }
            ctx.refreshTray();
        }
    });
    const transfers = { values: () => transferList.values() };
    /**
     * A transfer (see transfers.js); its work runs once it has its turn, and frees it when it ends. again(): starts it afresh
     * the same way (for "Retry" on a failed one; kept in memory here, never sent to the window)
     */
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

    /** Where downloads go: the folder chosen before, or ask (ask: always ask) */
    async function downloadDir(ask) {
        const kept = settings.get('downloadDir', '');
        if (!ask && kept && fs.existsSync(kept)) return kept;
        const r = await dialog.showOpenDialog(ctx.win, { title: T().chooseFolder, defaultPath: kept || app.getPath('downloads'), properties: ['openDirectory', 'createDirectory'] });
        if (r.canceled || !r.filePaths[0]) return '';
        settings.set('downloadDir', r.filePaths[0]);
        return r.filePaths[0];
    }

    /**
     * Download one file into a folder as a transfer; returns its id at once (progress comes as 'transfer' events). It waits for
     * its turn (two at once), and is kept in the settings until it ends, so one cut off by quitting carries on from its part
     * file at the next sign-in (resumePending)
     */
    async function startDownload({ urlPath, name, fallbackName, ask, meta = {}, dir: given = '' }) {
        const dir = given || await downloadDir(ask);
        if (!dir) return { cancelled: true };
        return runDownload({ urlPath, dir, name, fallbackName, meta });
    }
    function runDownload({ urlPath, dir, name, fallbackName, meta = {}, key = crypto.randomBytes(6).toString('hex') }) {
        // tried again: the same address into the same folder (a new key, so it is remembered for the next sign-in again)
        // the same file already coming: not a second transfer on the same .part file
        const going = [...transferList.values()].find((x) => x.info.kind === 'down' && x.info.urlPath === urlPath && x.info.dir === dir && isActive(x.info.state));
        if (going) { forgetPending(key); return { id: going.info.id }; }
        const again = () => { forgetPending(key); return runDownload({ urlPath, dir, name, fallbackName, meta }); };
        const t = transferStart('down', name || fallbackName || 'download', { ...meta, pendingKey: key, urlPath, dir }, again);
        rememberPending(key, { urlPath, dir, name, fallbackName, meta });
        let partFile = '';
        t.turn().then(() => download(api, {
            path: urlPath, dir, name, fallbackName, signal: t.signal,
            // the site's name for it: kept, so after a restart the part file is found again
            onName: (n) => { if (!name) rememberPending(key, { urlPath, dir, name: n, fallbackName, meta }); t.update({ name: n }); },
            onPart: (p) => { partFile = p; },
            onProgress: (received, total) => t.update({ received, total, pct: pct(received, total), state: 'running', text: '' }),
            onRetry: (seconds) => t.update({ state: 'retry', text: String(seconds), resumes: true })
        })).then((file) => {
            forgetPending(key);
            t.update({ state: 'done', pct: 100, path: file, name: path.basename(file) });
            transferNote(true, T().downloaded, path.basename(file), file);
        }, (err) => {
            const stopped = err instanceof Stopped || (err && err.stopped);
            // stopped because the session ended (not by the person): kept, and carried on at this account's next sign-in
            const kept = stopped && keepOnStop.delete(key);
            // stopped by the person: forgotten; cut off by quitting or by the network: tried again at the next sign-in
            if (!kept && (stopped || !(err instanceof ApiError && err.status === 0))) forgetPending(key);
            // stopped by the person: the half file goes too
            if (stopped && !kept && partFile) fs.promises.rm(partFile, { force: true }).catch(() => {});
            t.update({ state: stopped ? 'stopped' : 'failed', ...(stopped ? { text: '' } : failed(err)) });
            if (!stopped) transferNote(false, T().downloadFailed, `${t.info.name}: ${errorText(err)}`);
        }).catch(() => { /* recorded on the transfer above */ }).finally(() => t.done());
        return { id: t.id };
    }
    // downloads stopped by a forced sign-out: their part and entry are kept for the same account's next sign-in
    const keepOnStop = new Set();
    function stopForSignOut() {
        for (const x of transferList.values()) {
            if (x.info.kind === 'down' && x.info.pendingKey && isActive(x.info.state)) keepOnStop.add(x.info.pendingKey);
        }
        transferList.cancelAll();
    }
    const accountId = () => { try { const a = api.account(); return a && a.id ? String(a.id) : ''; } catch (_) { return ''; } };
    function rememberPending(key, v) {
        const all = settings.get('pendingDownloads', {});
        all[key] = { ...v, account: accountId(), at: Date.now() };
        settings.set('pendingDownloads', all);
    }
    function forgetPending(key) {
        const all = settings.get('pendingDownloads', {});
        if (!all[key]) return;
        delete all[key];
        settings.set('pendingDownloads', all);
    }
    /** Downloads cut off last time (quit, crash, the network): on again from their part files, at most a week old */
    function resumePending() {
        const all = settings.get('pendingDownloads', {});
        for (const [key, v] of Object.entries(all)) {
            const ok = v && typeof v === 'object' && sitePath('file', String(v.urlPath || '')) && typeof v.dir === 'string' && fs.existsSync(v.dir)
                && Date.now() - Number(v.at || 0) < 7 * 86400e3 && ![...transferList.values()].some((t) => t.info.pendingKey === key)
                // only the account that started it (another person signing in on this PC does not get it)
                && (!v.account || v.account === accountId());
            if (!ok) { forgetPending(key); continue; }
            runDownload({ urlPath: v.urlPath, dir: v.dir, name: v.name ? safeName(String(v.name), 'download') : '', fallbackName: safeName(String(v.fallbackName || ''), 'download'), meta: { ...(v.meta || {}), resumed: true }, key });
        }
    }

    /**
     * Upload a finished ZIP in pieces as a transfer; after(): once the site took it; again(): the whole way it was started,
     * its checks included (see uploadPicked, uploadFromStudio), for "Retry"
     */
    function startUpload(group, taskId, file, after = async () => {}, fields = {}, again = null) {
        const busy = [...transfers.values()].some((t) => t.info.taskId === taskId && t.info.kind === 'up' && isActive(t.info.state));
        need(!busy, 'already uploading');
        const t = transferStart('up', path.basename(file), { taskId, ...(fields.unchecked ? { unchecked: true } : {}) }, again);
        t.turn().then(() => uploadResult(api, {
            org: group, taskId, file, signal: t.signal, fields,
            on: {
                start: (received, total) => t.update({ received, total, resumed: received > 0, pct: pct(received, total) }),
                progress: (received, total) => t.update({ received, total, state: 'running', text: '', pct: total ? pct(received, total) : 99 }),
                retry: (seconds) => t.update({ state: 'retry', text: String(seconds) }),
                back: () => t.update({ state: 'running', text: '' })
            }
        })).then(async (end) => {
            const v = finishVerdict(end);
            t.update({ state: v.good ? 'done' : 'failed', pct: 100, result: { ...end, ...v }, text: v.waiting ? '' : end.text });
            transferNote(v.good, v.good ? T().uploaded : T().uploadFailed, t.info.name);
            if (!v.good) return;
            // what comes after (the upload mark in Studio): the site has the ZIP, so the upload stays done; what failed is
            // said on it (afterFailed), never an unhandled rejection
            try { await after(); } catch (err) { t.update({ afterFailed: true, text: err && (err.said || err.en || err.message) || 'error', hint: hintOf(err) }); }
        }, (err) => {
            const stopped = err instanceof Stopped || (err && err.stopped);
            const status = err instanceof PieceError || err instanceof ApiError ? err.status : 0;
            t.update({ state: stopped ? 'stopped' : 'failed', status, text: stopped ? '' : err.said || (err instanceof ApiError && err.status ? err.message : ''), ...(stopped ? {} : { hint: hintOf(err) }) });
            if (!stopped) transferNote(false, T().uploadFailed, t.info.name);
        }).catch(() => { /* recorded on the transfer above */ }).finally(() => t.done());
        return { id: t.id };
    }

    async function pickFile({ zip = false } = {}) {
        const r = await dialog.showOpenDialog(ctx.win, {
            title: zip ? T().chooseZip : T().chooseFile, properties: ['openFile'],
            filters: zip ? [{ name: T().zip, extensions: ['zip'] }] : [{ name: T().allFiles, extensions: ['*'] }]
        });
        return r.canceled || !r.filePaths[0] ? '' : r.filePaths[0];
    }

    return { transferList, transfers, transferStart, transferNote, startDownload, runDownload, forgetPending, resumePending, stopForSignOut, startUpload, pickFile };
}

module.exports = { createTransferFlow };
