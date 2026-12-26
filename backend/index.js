// @ts-check
'use strict';

// Ybtianke desktop app: its own window and screens (frontend, React), connected to the website through its API only.
// No web page of the site is shown and nothing runs a local server: this main process makes every network call
// (backend/net/api.js, live.js, files.js) and the window asks for what it needs through a small bridge (backend/preload.js →
// backend/handlers/*.js, one file per area, registered below). What a browser tab cannot do is here too: the tray (closing
// keeps it running, so messages still come), native notifications, the unread count on the taskbar, downloads and uploads
// that resume, and updates from the site.
// One app with Ybtianke Studio inside (MERGE.md): signed out it is the offline tasker (the Studio home, no network at all);
// signed in it is also chat, calls and meetings, shots to and from Studio, and the live task situation (backend/studio/nowshare.js).

// This file: start-up, the shared things the handlers use (ctx) and the IPC loop. The window, the tray, the connection's state and
// crash handling are in backend/app/.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, shell, ipcMain, nativeImage, dialog, protocol, safeStorage, session, desktopCapturer } = require('electron');
const { createSettings, builtInSite, updateSite } = require('./app/settings');
const { createLog } = require('./app/log');
const { createConnection } = require('./app/connection');
const { watchCrashes } = require('./app/crash');
const { createAppTray } = require('./app/tray');
const { createAppWindow } = require('./app/window');
const { guarded, fromAppWindow } = require('./app/guard');
const { createUpdates } = require('./updates/updates');
const { keepStartMenuEntry } = require('./app/startmenu');
const textsFor = require('./app/texts');
const { createApi } = require('./net/api');
const { createSessionStore } = require('./net/session-store');
const { createLive } = require('./net/live');
const { createPresence } = require('./app/presence');
const { createGrants, createCalls } = require('./net/upload');
const { download } = require('./transfers/files');
const { trackTransfer } = require('./transfers/track');
const { CHANNELS } = require('./app/channels');
const { createStudio } = require('./studio/studio');
const { createBlenderCheck } = require('./studio/blendercheck');
const { createReview } = require('./studio/review');
const { createTeamNow } = require('./team/teamnow');
const { createChatCache } = require('./chat/chatcache');
const { createDrafts } = require('./app/drafts');
const { createReporter } = require('./app/reporter');
const { need, str, said } = require('./shared/helpers');
const { createStudioOpen } = require('./studio/studioopen');
const { createAlerts } = require('./app/alerts');
const { createTransferFlow } = require('./transfers/transferflow');
const { createWorkFlow } = require('./work/workflow');
const { MEDIA_ASKS, createProtocol } = require('./app/protocol');
const { setStartAtLogin } = require('./app/login');
const { pickShare } = require('./app/sharepick');
const { appUserModelId } = require('./app/appid');
const { moveOldData, studioFolder, oldExe } = require('./app/rename');

// The window's calls, one file per area: each exports (ctx) => ({ 'channel.name': handler, … })
const HANDLERS = ['app', 'settings', 'auth', 'chat', 'work', 'studio', 'team', 'briefs', 'site', 'transfer'].map((n) => require(`./handlers/${n}`));

const APP_DIR = path.join(__dirname, '..');
/** The system's name, as the site is told it */
const OS = process.platform === 'win32' ? 'Windows' : process.platform;
const UNREAD_MS = 60_000;
// Windows groups taskbar buttons by this ID: the installer's shortcuts, the app and Studio share it; a development run has its
// own (backend/app/appid.js)
const APP_USER_MODEL_ID = appUserModelId(app.isPackaged);

// The window's pages come from app://m3d/ (the built files in frontend/dist), never from the network
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: false, stream: true } }]);

// development only: MODEL3D_USER_DATA is another data folder, so a test run works beside the installed app (its own sign-in,
// settings and single-instance lock). The installed app ignores it
if (!app.isPackaged && process.env.MODEL3D_USER_DATA) app.setPath('userData', path.resolve(process.env.MODEL3D_USER_DATA));

// The app was Model3D up to 1.1.4 (backend/app/rename.js): its data folder moves to the new name once, before anything reads
// it (the single-instance lock is in it too); one that cannot move yet stays in use where it is
const renamed = app.isPackaged ? moveOldData(app.getPath('appData'), app.getPath('userData')) : 'none';
if (renamed === 'old') app.setPath('userData', path.join(app.getPath('appData'), 'Model3D'));

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    let win = null;
    let tray = null;
    let trayPopup = null; // the tray's menu window (made with the tray)
    let quitting = false;
    let updates = null;
    // the main process's log (logs/main.log): errors nothing caught, failed updates; scrubbed like error reports
    const log = createLog(path.join(app.getPath('userData'), 'logs', 'main.log'), { home: app.getPath('home') });
    // an installed app takes https only (plain http only for a site on this computer)
    let settings;
    try {
        settings = createSettings(app.getPath('userData'), builtInSite(APP_DIR), { packaged: app.isPackaged, onError: (e) => log.write('settings', e) });
    } catch (err) {
        log.write('database', err);
        dialog.showErrorBox('Ybtianke', '无法读取本地数据库。请关闭应用并重试。\nCannot read desktop.sqlite. Close the app and try again.');
        app.exit(1);
    }
    const lang = () => (settings.get('lang', 'zh') === 'en' ? 'en' : 'zh');
    const T = () => textsFor(lang());
    const icon = () => nativeImage.createFromPath(path.join(APP_DIR, 'build', 'icon.png'));
    const notifyOn = () => settings.get('notify', true) !== false;
    const send = (channel, data) => { if (win && !win.isDestroyed()) win.webContents.send('m3d:event', channel, data); };

    // Ybtianke Studio: Documents\Ybtianke Studio (MODEL3D_DOCUMENTS stands in for Documents, for tests), set up from the installed
    // Ybtianke Studio, which has its own installer (a development run uses the build in Studio's repository, or MODEL3D_STUDIO_APP). The two
    // variables are for development only: the installed app ignores them (no one else can point it at other files)
    const dev = (name) => (!app.isPackaged ? process.env[name] || '' : '');
    // (Documents\Model3D Studio up to 1.1.4: moved to the new name when nothing in it is open, backend/app/rename.js)
    const studioRoot = studioFolder(dev('MODEL3D_DOCUMENTS') || app.getPath('documents'), { move: app.isPackaged });
    const studioProgram = path.join(process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local'), 'Programs', 'Ybtianke Studio');
    const studioSource = dev('MODEL3D_STUDIO_APP')
        || (app.isPackaged ? path.join(studioProgram, 'resources', 'studio', 'app') : require('../scripts/studio-dir').built());
    let studioError = null;
    const isBlender = createBlenderCheck(() => send('studio', { changed: true }));
    const studio = createStudio({
        root: studioRoot,
        source: studioSource,
        program: () => !app.isPackaged || fs.existsSync(path.join(studioProgram, 'Ybtianke Studio.exe')),
        onChange: () => send('studio', { changed: true }),
        onExit: () => lookAtStudio(),
        log: (text) => log.write('studio', text),
        // Studio's windows join the app's taskbar button (Da-ybstudio: addon/model3d_studio/taskbar.py)
        window: { id: APP_USER_MODEL_ID, exe: app.isPackaged ? process.execPath : '', name: 'Ybtianke' },
        keep: {
            get: (k, d) => settings.get(k, d),
            set: (k, v) => settings.set(k, v),
            isBlender // a Studio started by an app that has quit since
        }
    });

    const store = createSessionStore(app.getPath('userData'), safeStorage);
    const api = createApi({
        site: () => settings.site(), version: app.getVersion(), lang, store,
        os: OS,
        onSignedOut: () => signedOut(),
        // any answer from the site (a cached chat list or a local call is not one) ends the offline banner
        onReached: () => connection.setOnline(true)
    });
    const review = createReview({ api, studio: { ...studio, open: (pkg) => openShot(pkg) }, root: studioRoot, download, track: (name, work, signal) => trackTransfer(ctx.transferStart, name, work, { review: true }, signal) });
    const chatCache = createChatCache(app.getPath('userData'), safeStorage, {
        site: () => settings.site(),
        onError: (e) => log.write('chat-cache', e.code || e.name)
    });
    const drafts = createDrafts(app.getPath('userData'), safeStorage, { site: () => settings.site(), onError: (e) => log.write('drafts', e.code || e.name) });
    const teamNow = createTeamNow({ get: () => api.get('/api/v1/app/now'), onChange: (v) => send('team-now', v) });
    const reporter = createReporter({
        on: () => settings.get('reportErrors', false) === true, signedIn: () => activeAccountSafe(),
        post: (body) => api.post('/api/v1/app/errors', body, { timeoutMs: 15_000 }),
        version: app.getVersion(), os: OS, home: app.getPath('home')
    });
    const activeAccountSafe = () => { try { return activeAccount(); } catch (_) { return false; } };
    watchCrashes({ log, reporter, lang, busy: () => busyNow(), quitting: () => { quitting = true; } });
    const live = createLive({
        site: () => settings.site(), api,
        onEvent: (event, data) => { if (event === 'open') presence.opened(); liveEvent(event, data); },
        onState: (up) => { send('live-state', up); if (up) connection.setOnline(true); }
    });
    const connection = createConnection({ api, live, onChange: (v) => { send('net', { online: v }); refreshTray(); } });
    // online for the others only while the window is in front (backend/app/presence.js)
    const presence = createPresence({ send: (type, data) => live.send(type, data) });

    const activeAccount = () => { const a = api.account(); return Boolean(a && a.status === 'active' && api.signedIn()); };

    // ---------- What the handlers and the helper modules share ----------
    const ctx = {
        api, settings, studio, studioRoot, review, chatCache, drafts, teamNow, reporter, live, log,
        lang, T, icon, notifyOn, send, show, activeAccount, accountChanged, signedOut, refreshTray,
        busyNow: () => busyNow(), // (a const further down)
        need, str, said, APP_DIR,
        // the files the person gave the app (dropped, pasted, picked in the window), and the calls the window may stop by id
        grants: createGrants(), calls: createCalls(),
        get win() { return win; },
        get tray() { return tray; },
        get updates() { return updates; },
        get online() { return connection.online(); },
        get studioError() { return studioError; },
        get quitting() { return quitting; },
        set quitting(v) { quitting = v; },
        inCall: false
    };
    // each module adds its functions to ctx; a later one may use an earlier one's
    Object.assign(ctx, createStudioOpen(ctx));
    Object.assign(ctx, createAlerts(ctx));
    Object.assign(ctx, createTransferFlow(ctx));
    Object.assign(ctx, createWorkFlow(ctx));
    Object.assign(ctx, createProtocol(ctx));
    const { nowShare, sendNow, lookAtStudio, openShot, liveEvent, checkUnread, resetAlerts, transferList, resumePending } = ctx;

    /** The account now: active ones get the live connection, the unread count and notifications */
    function accountChanged(account) {
        if (account && account.status === 'active') {
            live.start();
            checkUnread();
            nowShare.reset();
            sendNow();
            resumePending();
        } else {
            live.stop();
            resetAlerts();
        }
    }

    function signedOut() {
        ctx.uncheckedFiles.clear();
        ctx.stopForSignOut();
        ctx.forgetMedia();
        live.stop();
        nowShare.stop();
        chatCache.clear();
        drafts.clear();
        ctx.grants.clear();
        teamNow.clear();
        resetAlerts();
        sendNow();
        send('signed-out', {});
    }

    // ---------- What the window may ask (backend/preload.js lists the same channels; backend/handlers/*.js answer them) ----------
    const handlers = Object.assign({}, ...HANDLERS.map((make) => make(ctx)));

    // Every channel the preload lists has a handler here and nothing else is answered (test/bridge.test.js checks both lists)
    for (const name of CHANNELS) {
        const fn = handlers[name];
        if (!fn) throw new Error(`no handler for ${name}`);
        // only the app's own window, on its own page (backend/app/guard.js)
        ipcMain.handle(`m3d:${name}`, guarded(name, fn, () => win, (channel, err, answer) => {
            if (answer.error.status === 0 && answer.error.code === 'network') connection.setOnline(false);
            if (answer.error.status >= 500 && answer.error.code === 'error') reporter.report(channel, err).catch(() => {});
        }));
    }

    // The preload grants the paths of files the person dropped, pasted or picked in the window (trusted events only, from its
    // own isolated world): only those may be sent by path (backend/net/upload.js)
    ipcMain.on('m3d:grant', (e, paths) => {
        if (!fromAppWindow(e, win) || !Array.isArray(paths) || paths.length > 50) return;
        ctx.grants.grant(paths.filter((p) => typeof p === 'string'));
    });

    // ---------- Window ----------
    const createWindow = () => { win = createAppWindow(ctx, presence); };

    function show() {
        if (!win || win.isDestroyed()) {
            createWindow();
            win.once('ready-to-show', () => win.show());
            return;
        }
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
    }

    /** Busy: Studio (Blender) is open, a transfer is queued or moving, a message or file is being sent, or a call (an update waits) */
    const busyNow = () => studio.running() || transferList.busy() || api.sending() > 0 || ctx.inCall === true;
    /** A random ID of this install (32 hex), made once; it says nothing about the person or the computer */
    function installId() {
        let id = settings.get('installId', '');
        if (!/^[0-9a-f]{32}$/.test(id)) { id = crypto.randomBytes(16).toString('hex'); settings.set('installId', id); }
        return id;
    }
    // an open menu shows the new state (words, unread, update ready) when it changes
    function refreshTray() { if (trayPopup) trayPopup.refresh(); }

    app.on('second-instance', show);
    app.on('before-quit', () => { quitting = true; if (updates) updates.quitting(); drafts.flush(); live.stop(); studio.stopWatching(); });
    app.on('window-all-closed', () => { if (quitting) app.quit(); });
    app.on('activate', show);
    // Nothing else may open a window or a web view
    app.on('web-contents-created', (_e, contents) => {
        contents.on('will-attach-webview', (ev) => ev.preventDefault());
        contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    });

    app.whenReady().then(async () => {
        if (process.platform === 'win32') app.setAppUserModelId(APP_USER_MODEL_ID);
        // the Start menu says "Ybtianke" (backend/app/startmenu.js), before any notification makes Electron add its own
        if (process.platform === 'win32' && app.isPackaged) {
            // "Start with Windows" pointed at the old program file (Programs\Model3D\Model3D.exe): now at this one
            if (renamed === 'moved') {
                try {
                    const old = oldExe(process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local'));
                    if (app.getLoginItemSettings({ path: old, args: ['--hidden'] }).openAtLogin) setStartAtLogin(true);
                } catch (err) { log.write('login', err); }
            }
            keepStartMenuEntry({ shell, appData: app.getPath('appData'), exe: process.execPath, id: APP_USER_MODEL_ID, log: (k, e) => log.write(k, e) });
        }
        protocol.handle('app', ctx.serveUi);
        // The camera, the microphone and the screen for calls, to the app's own window (app://m3d) only, and no other
        // permission (notifications come from this process)
        session.defaultSession.setPermissionRequestHandler((wc, p, done) => done(MEDIA_ASKS.includes(p) && ctx.isAppWindow(wc)));
        session.defaultSession.setPermissionCheckHandler((wc, p) => MEDIA_ASKS.includes(p) && ctx.isAppWindow(wc));
        session.defaultSession.setDevicePermissionHandler(() => false);
        // sharing the screen in a call: the person picks the screen or window to share (never one chosen for them)
        session.defaultSession.setDisplayMediaRequestHandler((request, done) => {
            if (!win || win.isDestroyed() || !String(request.securityOrigin || '').startsWith('app://m3d')) return done({});
            pickShare({ desktopCapturer, dialog }, win, lang()).then((source) => done(source ? { video: source } : {}), () => done({}));
        });
        // The window loads nothing from the network itself, but the media server of a call it joined
        session.defaultSession.webRequest.onBeforeRequest((details, done) => done({ cancel: !ctx.mayLoad(details.url) }));
        createWindow();
        await store.ready().catch(() => null);
        // Ybtianke Studio: the folders, and the app inside it from the installer when its version differs
        studio.setup().then(() => { studioError = null; send('studio', { changed: true }); }, (err) => {
            studioError = { zh: err.zh || String(err.message || err), en: err.en || String(err.message || err) };
            send('studio', { changed: true });
        });
        studio.watch((now) => ctx.watched(now));
        lookAtStudio();
        setInterval(lookAtStudio, 5000);
        updates = createUpdates({
            // the build's own site only (build/site.json), never an address set in the app; https in an installed app
            site: () => updateSite(builtInSite(APP_DIR), { packaged: app.isPackaged, fallback: settings.site() }),
            log: (e) => log.write('update', e),
            // device: a random ID of this install (not of the person), so the site can offer a new version to some installs first
            release: (pressed) => api.get(`/api/v1/app/release?platform=windows&version=${encodeURIComponent(app.getVersion())}&device=${installId()}`, { anyway: Boolean(pressed) }),
            may: activeAccount,
            texts: T, icon,
            onChange: (status) => { send('update', status); refreshTray(); },
            // installed while hidden in the tray: the new version starts hidden too (the installer starts it without --hidden)
            beforeInstall: () => { quitting = true; settings.set('hiddenAfterUpdate', !win || win.isDestroyed() || !win.isVisible()); },
            busy: busyNow,
            declined: { get: () => String(settings.get('declinedUpdate', '') || ''), set: (v) => settings.set('declinedUpdate', v) },
            // away: the window hidden to the tray (a minimised window may still be in use)
            idle: () => !win || win.isDestroyed() || !win.isVisible(),
            installFailed: () => { quitting = false; }
        });
        ({ tray, popup: trayPopup } = createAppTray(ctx));
        updates.start();
        setInterval(() => checkUnread(), UNREAD_MS);
    }).catch((err) => {
        dialog.showErrorBox('Ybtianke', String(err && err.stack || err));
        app.exit(1);
    });
}
