'use strict';

// The window's only way out (window.m3d): a fixed list of calls answered by the main process (backend/index.js), and the
// events it sends. No Node, no file or network access in the window: it runs with contextIsolation and sandbox.
// The lists match backend/app/channels.js (test/bridge.test.js checks it).
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const CHANNELS = [
    'app.info', 'app.setSite', 'app.setLang', 'app.setTheme', 'app.setNotify', 'app.setStartAtLogin', 'app.checkUpdate', 'app.installUpdate',
    'app.openExternal', 'app.showItem', 'app.retry',
    'auth.resume', 'auth.login', 'auth.twoFactor', 'auth.code', 'auth.join', 'auth.resend', 'auth.verify', 'auth.me', 'auth.logout', 'auth.canBriefs', 'auth.passwordForm', 'auth.setPassword',
    'chat.list', 'chat.messages', 'chat.send', 'chat.sendFile', 'chat.read', 'chat.translate', 'chat.typing', 'chat.download', 'chat.image',
    'notices.list', 'notices.read',
    'work.page', 'work.claim', 'work.download', 'work.upload', 'work.sendFile', 'work.withdraw', 'work.toStudio', 'work.fromStudio',
    'studio.state', 'studio.list', 'studio.add', 'studio.addBlend', 'studio.open', 'studio.drives', 'studio.handIn', 'studio.remove', 'studio.forceClose', 'studio.selftest', 'studio.update',
    'studio.goBack', 'studio.guide', 'studio.folder', 'studio.now', 'studio.review', 'team.now',
    'briefs.list', 'briefs.get', 'briefs.feedback', 'briefs.sample', 'briefs.file',
    'transfer.history', 'transfer.recover', 'transfer.pause', 'transfer.limit', 'transfer.list', 'transfer.cancel', 'transfer.clear', 'transfer.retry',
    'site.visit', 'site.call', 'site.download',
    'work.toStudioAll', 'work.size', 'studio.matchTasks', 'studio.link', 'studio.askedUpload', 'studio.updateCheck', 'studio.updateFromSite', 'chat.pin', 'chat.sendData', 'app.alert',
    'chat.studioShot', 'meet.available', 'auth.logoutCheck', 'app.setLast', 'app.setPcName', 'app.chooseDownloads', 'app.setReportErrors', 'app.reportError', 'app.goBack',
    'me.scores', 'team.day', 'team.dayCsv', 'review.list', 'review.open', 'review.lock', 'review.decide', 'app.setInCall', 'site.cancel', 'site.kept',
    'chat.pickFile', 'chat.drafts', 'chat.saveDraft', 'chat.unsent', 'chat.saveUnsent', 'call.ring', 'call.ringEnd'
];
const EVENTS = ['live', 'live-state', 'net', 'unread', 'transfer', 'update', 'signed-out', 'password-needed', 'open', 'chat-file', 'brief-sample', 'studio', 'studio-now', 'team-now', 'chat-list', 'chat-messages', 'studio-opening', 'chat-mention', 'upload', 'window-shown', 'call-action'];
const allowed = new Set(CHANNELS);
const listeners = new Map(); // event → Set of callbacks

ipcRenderer.on('m3d:event', (_e, event, data) => {
    const set = listeners.get(event);
    if (set) for (const cb of set) { try { cb(data); } catch (_) { /* one screen's error is not the bridge's */ } }
});

// The files the person gives the app (dropped, pasted, picked in a file input): their paths are granted to the main process,
// which then lets the window send those files by path (read from disk there, never copied through the window). Only real
// events (isTrusted), seen here in the preload's own world: the page's code cannot grant a path itself.
const pathOf = (file) => { try { return webUtils.getPathForFile(file) || ''; } catch (_) { return ''; } };
const grant = (files) => {
    const paths = [...(files || [])].map(pathOf).filter(Boolean).slice(0, 50);
    if (paths.length) ipcRenderer.send('m3d:grant', paths);
};
window.addEventListener('drop', (e) => { if (e.isTrusted) grant(e.dataTransfer && e.dataTransfer.files); }, true);
window.addEventListener('paste', (e) => { if (e.isTrusted) grant(e.clipboardData && e.clipboardData.files); }, true);
window.addEventListener('change', (e) => {
    const t = e.target;
    if (e.isTrusted && t instanceof HTMLInputElement && t.type === 'file') grant(t.files);
}, true);

contextBridge.exposeInMainWorld('m3d', {
    /** Ask the main process: resolves with the answer, rejects with { status, code, message } */
    invoke: async (channel, ...args) => {
        if (!allowed.has(channel)) throw { status: 400, code: 'unknown-channel', message: channel };
        const out = await ipcRenderer.invoke(`m3d:${channel}`, ...args);
        if (out && out.ok) return out.value;
        throw (out && out.error) || { status: 500, code: 'error', message: 'error' };
    },
    /** The path of a file the person dropped, pasted or picked ('' for one with no file on disk, such as a pasted picture) */
    pathOf: (file) => pathOf(file),
    /** Listen to an event from the main process; returns the function that stops listening */
    on: (event, cb) => {
        if (!EVENTS.includes(event) || typeof cb !== 'function') return () => {};
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(cb);
        return () => { listeners.get(event)?.delete(cb); };
    }
});
