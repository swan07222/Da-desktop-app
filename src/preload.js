'use strict';

// The window's only way out (window.m3d): a fixed list of calls answered by the main process (src/main/index.js), and the
// events it sends. No Node, no file or network access in the window: it runs with contextIsolation and sandbox.
// The lists match src/main/app/channels.js (test/bridge.test.js checks it).
const { contextBridge, ipcRenderer } = require('electron');

const CHANNELS = [
    'app.info', 'app.setSite', 'app.setLang', 'app.setTheme', 'app.setNotify', 'app.setStartAtLogin', 'app.checkUpdate', 'app.installUpdate',
    'app.openExternal', 'app.showItem', 'app.retry',
    'auth.resume', 'auth.login', 'auth.twoFactor', 'auth.code', 'auth.join', 'auth.resend', 'auth.verify', 'auth.me', 'auth.logout', 'auth.canBriefs',
    'chat.list', 'chat.messages', 'chat.send', 'chat.sendFile', 'chat.read', 'chat.translate', 'chat.typing', 'chat.download', 'chat.image',
    'notices.list', 'notices.read',
    'work.page', 'work.claim', 'work.download', 'work.upload', 'work.toStudio', 'work.fromStudio',
    'studio.state', 'studio.list', 'studio.add', 'studio.open', 'studio.drives', 'studio.handIn', 'studio.selftest', 'studio.update',
    'studio.goBack', 'studio.guide', 'studio.folder', 'studio.now', 'studio.review', 'team.now',
    'briefs.list', 'briefs.get', 'briefs.feedback', 'briefs.sample', 'briefs.file',
    'transfer.list', 'transfer.cancel', 'transfer.clear', 'transfer.retry',
    'site.visit', 'site.call', 'site.download',
    'work.toStudioAll', 'work.size', 'studio.matchTasks', 'studio.link', 'studio.askedUpload', 'studio.updateCheck', 'studio.updateFromSite', 'chat.pin', 'chat.sendData', 'app.alert',
    'chat.studioShot', 'meet.available', 'auth.logoutCheck', 'app.setLast', 'app.setPcName', 'app.setReportErrors', 'app.reportError', 'app.goBack',
    'me.scores', 'team.day', 'team.dayCsv', 'review.list', 'app.setInCall'
];
const EVENTS = ['live', 'live-state', 'net', 'unread', 'transfer', 'update', 'signed-out', 'open', 'chat-file', 'brief-sample', 'studio', 'studio-now', 'team-now', 'chat-list', 'chat-messages', 'studio-opening', 'chat-mention'];
const allowed = new Set(CHANNELS);
const listeners = new Map(); // event → Set of callbacks

ipcRenderer.on('m3d:event', (_e, event, data) => {
    const set = listeners.get(event);
    if (set) for (const cb of set) { try { cb(data); } catch (_) { /* one screen's error is not the bridge's */ } }
});

contextBridge.exposeInMainWorld('m3d', {
    /** Ask the main process: resolves with the answer, rejects with { status, code, message } */
    invoke: async (channel, ...args) => {
        if (!allowed.has(channel)) throw { status: 400, code: 'unknown-channel', message: channel };
        const out = await ipcRenderer.invoke(`m3d:${channel}`, ...args);
        if (out && out.ok) return out.value;
        throw (out && out.error) || { status: 500, code: 'error', message: 'error' };
    },
    /** Listen to an event from the main process; returns the function that stops listening */
    on: (event, cb) => {
        if (!EVENTS.includes(event) || typeof cb !== 'function') return () => {};
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(cb);
        return () => { listeners.get(event)?.delete(cb); };
    }
});
