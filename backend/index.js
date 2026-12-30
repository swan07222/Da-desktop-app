// @ts-check
'use strict';

// Ybtianke desktop app: its own window and screens (frontend, React), connected to the website through its API only.
// No web page of the site is shown and nothing runs a local server: this main process makes every network call
// (backend/net/api.js and live.js, backend/transfers/files.js) and the window asks for what it needs through a small bridge
// (backend/preload.js → backend/handlers/*.js, one file per area, registered below). What a browser tab cannot do is here too: the tray (closing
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

// `--self-check`: started once before it is published, in folders of its own (backend/app/selfcheck.js); null for everybody
// else. Before the other files are loaded: one that is missing from the package is an answer too
const check = require('./app/selfcheck').selfCheck(app);

const { createSettings, builtInSite, updateSite, languageOf } = require('./app/settings');
const { createLog } = require('./app/log');
const { createConnection } = require('./app/connection');
const { watchCrashes } = require('./app/crash');
const { createBusy } = require('./app/busy');
const { createAppTray } = require('./app/tray');
const { createAppWindow } = require('./app/window');
const { guarded, fromAppWindow } = require('./app/guard');
const { createUpdates } = require('./updates/updates');
const { keepStartMenuEntry } = require('./app/startmenu');
const textsFor = require('./app/texts');
const { createApi } = require('./net/api');
const { createNet } = require('./net/connect');
const { createSessionStore } = require('./net/session-store');
const { createLive } = require('./net/live');
const { createPresence } = require('./app/presence');
const { createGrants, createCalls } = require('./net/upload');
const { download } = require('./transfers/files');
const { trackTransfer } = require('./transfers/track');
const { CHANNELS } = require('./app/channels');
const { createStudio } = require('./studio/studio');
const { createBlenderCheck } = require('./studio/blendercheck');
const { createProgramCheck } = require('./studio/programcheck');
const { createSetupWatch } = require('./studio/setupwatch');
const { createReview } = require('./studio/review');
const { createTeamNow } = require('./team/teamnow');
const { createChatCache } = require('./chat/chatcache');
const { createDrafts } = require('./app/drafts');
const { createCopies } = require('./app/copies');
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
/** The window counts down this long before an update restarts it by itself */
const RESTART_MS = 60_000;
// Windows groups taskbar buttons by this ID: the installer's shortcuts, the app and Studio share it; a development run has its
// own (backend/app/appid.js)
const APP_USER_MODEL_ID = appUserModelId(app.isPackaged);

// The window's pages come from app://m3d/ (the built files in frontend/dist), never from the network
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: false, stream: true } }]);

// development only: MODEL3D_USER_DATA is another data folder, so a test run works beside the installed app (its own sign-in,
// settings and single-instance lock). The installed app ignores it
if (!check && !app.isPackaged && process.env.MODEL3D_USER_DATA) app.setPath('userData', path.resolve(process.env.MODEL3D_USER_DATA));

// The app was Model3D up to 1.1.4 (backend/app/rename.js): its data folder moves to the new name once, before anything reads
// it (the single-instance lock is in it too); one that cannot move yet stays in use where it is
const renamed = app.isPackaged && !check ? moveOldData(app.getPath('appData'), app.getPath('userData')) : 'none';
if (renamed === 'old') app.setPath('userData', path.join(app.getPath('appData'), 'Model3D'));

if (!check && !app.requestSingleInstanceLock()) {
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
    // the very first start speaks Windows' language; after that the one kept (Chinese for a profile from before this choice)
    if (settings && settings.fresh) settings.set('lang', languageOf(app.getPreferredSystemLanguages()));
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
    const inProgram = (file) => fs.existsSync(path.join(studioProgram, file));
    const isBlender = createBlenderCheck(() => send('studio', { changed: true }));
    const studioWindow = createProgramCheck();
    const studio = createStudio({
        root: studioRoot,
        source: studioSource,
        exe: path.join(studioProgram, 'Ybtianke Studio.exe'),
        program: () => !app.isPackaged || inProgram('Ybtianke Studio.exe'),
        whole: () => !app.isPackaged || inProgram('Uninstall Ybtianke Studio.exe'), // its installer writes this one last
        onChange: () => send('studio', { changed: true }),
        onExit: () => lookAtStudio(),
        log: (text) => log.write('studio', text),
        // Studio's windows join the app's taskbar button (Da-ybstudio: addon/model3d_studio/taskbar.py)
        window: { id: APP_USER_MODEL_ID, exe: app.isPackaged ? process.execPath : '', name: 'Ybtianke' },
        lang,
        keep: {
            get: (k, d) => settings.get(k, d),
            set: (k, v) => settings.set(k, v),
            isBlender // a Studio started by an app that has quit since
        }
    });

    const setupWatch = createSetupWatch({ studio, windowOpen: () => studioWindow.sure(), onChange: () => send('studio', { changed: true }) });

    const store = createSessionStore(app.getPath('userData'), safeStorage);
    // connections as Windows makes them: its proxy, and the certificates it trusts (backend/net/connect.js)
    const network = createNet({ resolveProxy: (url) => session.defaultSession.resolveProxy(url), onError: (e) => log.write('network', e) });
    const api = createApi({
        fetch: network.fetch,
        site: () => settings.site(), version: app.getVersion(), lang, store,
        os: OS,
        onSignedOut: (why) => signedOut(why),
        // any answer from the site (a cached chat list or a local call is not one) ends the offline banner
        onReached: () => connection.setOnline(true),
        onTrouble: (err) => connection.trouble(err),
        // a password has to be chosen first: the window shows that step, and nothing else is asked of the site meanwhile
        onGate: (code) => { if (code === 'password-needed') { live.stop(); send('password-needed', {}); } }
    });
    const review = createReview({ api, studio: { ...studio, open: (pkg) => openShot(pkg) }, root: studioRoot, download, track: (name, work, signal) => trackTransfer(ctx.transferStart, name, work, { review: true }, signal) });
    const chatCache = createChatCache(app.getPath('userData'), safeStorage, {
        site: () => settings.site(),
        onError: (e) => log.write('chat-cache', e.code || e.name)
    });
    const drafts = createDrafts(app.getPath('userData'), safeStorage, { site: () => settings.site(), onError: (e) => log.write('drafts', e.code || e.name) });
    const copies = createCopies(app.getPath('userData'), safeStorage, { site: () => settings.site(), onError: (e) => log.write('copies', e.code || e.name) });
    const teamNow = createTeamNow({ get: () => api.get('/api/v1/app/now'), onChange: (v) => send('team-now', v) });
    const reporter = createReporter({
        on: () => settings.get('reportErrors', false) === true, signedIn: () => activeAccountSafe(),
        post: (body) => api.post('/api/v1/app/errors', body, { timeoutMs: 15_000 }),
        version: app.getVersion(), os: OS, home: app.getPath('home')
    });
    const activeAccountSafe = () => { try { return activeAccount(); } catch (_) { return false; } };
    /** Start the app again after an error inside it, with a ready update when there is one */
    function restart() {
        const plain = () => { quitting = true; app.relaunch(); app.quit(); };
        if (updates) updates.restart(plain); else plain();
    }
    if (!check) watchCrashes({ log, reporter, lang, busy: () => busyNow(), restart });
    const live = createLive({
        site: () => settings.site(), api, connect: network.createConnection,
        onError: (err) => { if (err && err.code) connection.trouble(err); },
        onEvent: (event, data) => { if (event === 'open') presence.opened(); liveEvent(event, data); },
        onState: (up) => { send('live-state', up); if (up) connection.setOnline(true); }
    });
    const connection = createConnection({ api, live, onChange: (v, words) => { send('net', { online: v, ...words }); refreshTray(); }, log: (text) => log.write('network', text) });
    // online for the others while somebody is at this PC (backend/app/presence.js)
    const presence = createPresence({ send: (type, data) => live.send(type, data) });

    /** Signed in to an account that can work: let in by an admin, and its password chosen */
    const works = (a) => Boolean(a && a.status === 'active' && !a.mustSetPassword);
    const activeAccount = () => works(api.account()) && api.signedIn();

    // ---------- What the handlers and the helper modules share ----------
    const ctx = {
        api, settings, studio, studioRoot, review, chatCache, drafts, copies, teamNow, reporter, live, log,
        lang, T, icon, notifyOn, send, show, restart, activeAccount, accountChanged, signedOut, refreshTray,
        // (consts further down) is something going on, what it is ('' for nothing), and hold('sending'): something began that an
        // update and "Quit" must wait for; it answers the function that says it is over
        busyNow: () => busyNow(), busyWith: () => busy.reason(), hold: (why) => busy.hold(why),
        // during('transfer', work): the same for as long as the work runs (a copy to a stick); copying(): one is running
        during: (why, work) => busy.during(why, work), copying: () => busy.doing('transfer'),
        need, str, said, APP_DIR, fetch: network.fetch,
        // the files the person gave the app (dropped, pasted, picked in the window), and the calls the window may stop by id
        grants: createGrants(), calls: createCalls(),
        get win() { return win; },
        get tray() { return tray; },
        get updates() { return updates; },
        get online() { return connection.online(); },
        get netWords() { return connection.words(); },
        get studioError() { return setupWatch.error(); },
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
        if (works(account)) {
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

    /** why: 'ended' when the site no longer took the sign-in: the sign-in screen says so */
    function signedOut(why = '') {
        ctx.uncheckedFiles.clear();
        ctx.stopForSignOut();
        ctx.forgetMedia();
        live.stop();
        nowShare.stop();
        chatCache.clear();
        if (why === 'ended') drafts.leave(); else drafts.clear();
        copies.clear();
        ctx.grants.clear();
        teamNow.clear();
        resetAlerts();
        sendNow();
        send('signed-out', { why });
    }

    // ---------- What the window may ask (backend/preload.js lists the same channels; backend/handlers/*.js answer them) ----------
    const handlers = Object.assign({}, ...HANDLERS.map((make) => make(ctx)));

    // Every channel the preload lists has a handler here and nothing else is answered (test/bridge.test.js checks both lists)
    for (const name of CHANNELS) {
        const fn = handlers[name];
        if (!fn) throw new Error(`no handler for ${name}`);
        // only the app's own window, on its own page (backend/app/guard.js)
        ipcMain.handle(`m3d:${name}`, guarded(name, fn, () => win, (channel, err, answer) => {
            if (answer.error.status === 0 && answer.error.code === 'network') connection.setOnline(false, err);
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

    /** What an update and "Quit" wait for (backend/app/busy.js): Studio open (Blender, or its own window), a call, a transfer queued or moving, a message or file being sent */
    const busy = createBusy({ studio: () => studio.running() || studioWindow.open(), call: () => ctx.inCall === true, transfer: () => transferList.busy(), sending: () => api.sending() > 0 });
    const busyNow = () => Boolean(busy.reason());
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
        if (process.platform === 'win32' && app.isPackaged && !check) {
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
        presence.follow(require('electron').powerMonitor); // only usable once the app is ready
        createWindow();
        if (check) { if (network.proxied) check.watch(win); else check.end('requests cannot be given a proxy'); return; }
        await store.ready().catch(() => null);
        // Ybtianke Studio: the folders, and the app inside it from the installed program when its version differs
        const lookForSetup = () => { setupWatch.look().catch((e) => log.write('studio', e)); };
        lookForSetup();
        studio.watch((now) => ctx.watched(now));
        lookAtStudio();
        setInterval(() => { lookAtStudio(); lookForSetup(); }, 5000);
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
            onFailed: () => show(),
            busy: () => busy.reason(), look: () => studioWindow.sure(),
            countdown: RESTART_MS,
            declined: { get: () => String(settings.get('declinedUpdate', '') || ''), set: (v) => settings.set('declinedUpdate', v) },
            memory: { get: (key, or) => settings.get(key, or), set: (key, value) => settings.set(key, value) },
            // away: the window hidden to the tray (a minimised window may still be in use)
            idle: () => !win || win.isDestroyed() || !win.isVisible()
        });
        ({ tray, popup: trayPopup } = createAppTray(ctx));
        updates.start();
        setInterval(() => checkUnread(), UNREAD_MS);
    }).catch((err) => {
        dialog.showErrorBox('Ybtianke', String(err && err.stack || err));
        app.exit(1);
    });
}
