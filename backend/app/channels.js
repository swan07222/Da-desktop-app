// @ts-check
'use strict';

// The calls the window may make (backend/preload.js keeps the same list: a sandboxed preload cannot load this file;
// test/bridge.test.js checks that the two lists match and that every one has one handler in backend/handlers/*.js)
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

/** Events the main process sends the window */
const EVENTS = ['live', 'live-state', 'net', 'unread', 'transfer', 'update', 'signed-out', 'password-needed', 'open', 'chat-file', 'brief-sample', 'studio', 'studio-now', 'team-now', 'chat-list', 'chat-messages', 'studio-opening', 'chat-mention', 'upload', 'window-shown', 'call-action'];

module.exports = { CHANNELS, EVENTS };
