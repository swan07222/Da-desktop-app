// @ts-check
'use strict';

// Ybtianke desktop app: its own window and screens (src/renderer, React), connected to the website through its API only.
// No web page of the site is shown and nothing runs a local server: this main process makes every network call
// (src/main/net/api.js, live.js, files.js) and the window asks for what it needs through a small bridge (src/preload.js →
// src/main/handlers/*.js, one file per area, registered below). What a browser tab cannot do is here too: the tray (closing
// keeps it running, so messages still come), native notifications, the unread count on the taskbar, downloads and uploads
// that resume, and updates from the site.
// One app with Ybtianke Studio inside (MERGE.md): signed out it is the offline tasker (the Studio home, no network at all);
// signed in it is also chat, calls and meetings, shots to and from Studio, and the live task situation (src/main/studio/nowshare.js).

// This file: start-up, the shared things the handlers use (ctx), the IPC loop, the window, the tray.

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { app, nativeTheme, BrowserWindow, Tray, Notification, shell, ipcMain, nativeImage, dialog, protocol, safeStorage, session, desktopCapturer } = require('electron');
const { createSettings, builtInSite, updateSite } = require('./app/settings');
const { createLog } = require('./app/log');
const { guarded, fromAppWindow } = require('./app/guard');
const { isActive, pct } = require('./shared/shots');
const { externalUrl } = require('./shared/rules');
const { createUpdates } = require('./updates/updates');
const { createTrayMenu } = require('./app/traymenu');
const { keepStartMenuEntry } = require('./app/startmenu');
const textsFor = require('./app/texts');
const { createApi } = require('./net/api');
const { createSessionStore } = require('./net/session-store');
const { createLive } = require('./net/live');
const { createPresence } = require('./app/presence');
const { createGrants, createCalls } = require('./net/upload');
const { download, Stopped } = require('./transfers/files');
const { CHANNELS } = require('./app/channels');
const { createStudio } = require('./studio/studio');
const { createReview } = require('./studio/review');
const { createTeamNow } = require('./team/teamnow');
const { createChatCache } = require('./chat/chatcache');
const { createReporter } = require('./app/reporter');
const { need, str, said, failed } = require('./shared/helpers');
const { createStudioOpen } = require('./studio/studioopen');
const { createAlerts } = require('./app/alerts');
const { createTransferFlow } = require('./transfers/transferflow');
const { createWorkFlow } = require('./work/workflow');
const { MEDIA_ASKS, createProtocol } = require('./app/protocol');
const { startAtLogin, setStartAtLogin } = require('./app/login');
const { pickShare } = require('./app/sharepick');
const { appUserModelId } = require('./app/appid');
const { keepNote } = require('./app/notes');
const { moveOldData, studioFolder, oldExe } = require('./app/rename');

// The window's calls, one file per area: each exports (ctx) => ({ 'channel.name': handler, … })
const HANDLERS = ['app', 'settings', 'auth', 'chat', 'work', 'studio', 'team', 'briefs', 'site', 'transfer'].map((n) => require(`./handlers/${n}`));

const APP_DIR = path.join(__dirname, '..', '..');
const UNREAD_MS = 60_000;
// Windows groups taskbar buttons by this ID: the installer's shortcuts, the app and Studio share it; a development run has its
// own (src/main/app/appid.js)
const APP_USER_MODEL_ID = appUserModelId(app.isPackaged);

// The window's pages come from app://m3d/ (the built files in src/renderer/dist), never from the network
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: false, stream: true } }]);

// development only: MODEL3D_USER_DATA is another data folder, so a test run works beside the installed app (its own sign-in,
// settings and single-instance lock). The installed app ignores it
if (!app.isPackaged && process.env.MODEL3D_USER_DATA) app.setPath('userData', path.resolve(process.env.MODEL3D_USER_DATA));

// The app was Model3D up to 1.1.4 (src/main/app/rename.js): its data folder moves to the new name once, before anything reads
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
    let told = false;
    let online = true;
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

    // Ybtianke Studio: Documents\Ybtianke Studio (MODEL3D_DOCUMENTS stands in for Documents, for tests), set up from the copy
    // the installer carries (resources/studio/app; a development run uses studio/dist, or MODEL3D_STUDIO_APP). The two
    // variables are for development only: the installed app ignores them (no one else can point it at other files)
    const dev = (name) => (!app.isPackaged ? process.env[name] || '' : '');
    // (Documents\Model3D Studio up to 1.1.4: moved to the new name when nothing in it is open, src/main/app/rename.js)
    const studioRoot = studioFolder(dev('MODEL3D_DOCUMENTS') || app.getPath('documents'), { move: app.isPackaged });
    const studioSource = dev('MODEL3D_STUDIO_APP')
        || (app.isPackaged ? path.join(process.resourcesPath, 'studio', 'app') : path.join(APP_DIR, 'studio', 'dist', 'Ybtianke-Offline-Studio', 'app'));
    let studioError = null;
    // is a pid a running blender.exe? asked of tasklist in the background: the answer kept is used meanwhile, never waited for
    let blenderSeen = { pid: 0, is: false, at: 0 };
    let blenderAsking = false;
    const askBlender = (pid) => {
        if (blenderAsking) return;
        blenderAsking = true;
        execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 5000 }, (err, out) => {
            blenderAsking = false;
            const is = !err && /blender\.exe/i.test(String(out));
            const changed = blenderSeen.pid === pid && blenderSeen.is !== is;
            blenderSeen = { pid, is, at: Date.now() };
            if (changed) send('studio', { changed: true });
        });
    };
    const studio = createStudio({
        root: studioRoot,
        source: fs.existsSync(path.join(studioSource, 'version.json')) ? studioSource : '',
        onChange: () => send('studio', { changed: true }),
        onExit: () => lookAtStudio(),
        log: (text) => log.write('studio', text),
        // Studio's windows join the app's taskbar button (studio/addon/model3d_studio/taskbar.py)
        window: { id: APP_USER_MODEL_ID, exe: app.isPackaged ? process.execPath : '', name: 'Ybtianke' },
        keep: {
            get: (k, d) => settings.get(k, d),
            set: (k, v) => settings.set(k, v),
            /** a Studio started by an app that has quit since: still there when its id is a running blender.exe */
            isBlender: (pid) => {
                if (blenderSeen.pid !== pid) blenderSeen = { pid, is: true, at: 0 };   // until tasklist says: the pid is alive
                if (Date.now() - blenderSeen.at >= 10_000) askBlender(pid);
                return blenderSeen.is;
            }
        }
    });

    const store = createSessionStore(app.getPath('userData'), safeStorage);
    const api = createApi({
        site: () => settings.site(), version: app.getVersion(), lang, store,
        os: process.platform === 'win32' ? 'Windows' : process.platform,
        onSignedOut: () => signedOut(),
        // any answer from the site (a cached chat list or a local call is not one) ends the offline banner
        onReached: () => setOnline(true)
    });
    // a review's files as transfers the window shows (progress, Stop; an update waits for them)
    const reviewTrack = async (name, work, signal) => {
        const t = ctx.transferStart('down', name, { review: true });
        try {
            await t.turn();
            const file = await work(signal ? AbortSignal.any([t.signal, signal]) : t.signal, (received, total) => t.update({ received, total, pct: pct(received, total), state: 'running' }));
            t.update({ state: 'done', pct: 100, path: file });
            return file;
        } catch (err) {
            t.update({ state: err instanceof Stopped || (err && err.stopped) ? 'stopped' : 'failed', ...failed(err) });
            throw err;
        } finally {
            t.done();
        }
    };
    const review = createReview({ api, studio: { ...studio, open: (pkg) => openShot(pkg) }, root: studioRoot, download, lang, track: reviewTrack });
    const chatCache = createChatCache(app.getPath('userData'), safeStorage, {
        site: () => settings.site(),
        onError: (e) => log.write('chat-cache', e.code || e.name)
    });
    const teamNow = createTeamNow({ get: () => api.get('/api/v1/app/now'), onChange: (v) => send('team-now', v) });
    const reporter = createReporter({
        on: () => settings.get('reportErrors', false) === true, signedIn: () => activeAccountSafe(),
        post: (body) => api.post('/api/v1/app/errors', body, { timeoutMs: 15_000 }),
        version: app.getVersion(), os: process.platform === 'win32' ? 'Windows' : process.platform, home: app.getPath('home')
    });
    const activeAccountSafe = () => { try { return activeAccount(); } catch (_) { return false; } };
    // an error nothing caught: written to logs/main.log (scrubbed), and reported when reporting is on. One that was thrown
    // (not a rejected promise) may have left the app half broken: once nothing is busy the person is offered a restart
    let offeredRestart = false;
    const crashed = (kind) => (err) => {
        log.write(kind, err);
        reporter.report('main', err).catch(() => {});
        if (kind === 'uncaught' && !offeredRestart && app.isReady()) offerRestart();
    };
    function offerRestart() {
        offeredRestart = true;
        const ask = () => {
            if (busyNow()) { setTimeout(ask, 30_000).unref(); return; }
            const en = lang() === 'en';
            dialog.showMessageBox({
                type: 'warning', title: 'Ybtianke', buttons: en ? ['Restart', 'Later'] : ['重新启动', '稍后'], defaultId: 0, cancelId: 1,
                message: en ? 'Something went wrong inside Ybtianke.' : 'Ybtianke 内部出错了。',
                detail: en ? 'Restart it so it works properly again. Your work in Studio is not affected.' : '请重新启动，让它恢复正常。Studio 里的工作不受影响。'
            }).then(({ response }) => { if (response === 0) { quitting = true; app.relaunch(); app.quit(); } }, () => {});
        };
        ask();
    }
    process.on('uncaughtException', crashed('uncaught'));
    process.on('unhandledRejection', crashed('unhandled-rejection'));
    const live = createLive({
        site: () => settings.site(), api,
        onEvent: (event, data) => { if (event === 'open') presence.opened(); liveEvent(event, data); },
        onState: (up) => { send('live-state', up); if (up) setOnline(true); }
    });
    // online for the others only while the window is in front (main/app/presence.js)
    const presence = createPresence({ send: (type, data) => live.send(type, data) });

    const activeAccount = () => { const a = api.account(); return Boolean(a && a.status === 'active' && api.signedIn()); };

    // ---------- What the handlers and the helper modules share ----------
    const ctx = {
        api, settings, studio, studioRoot, review, chatCache, teamNow, reporter, live,
        lang, T, icon, notifyOn, send, show, activeAccount, accountChanged, signedOut, refreshTray,
        busyNow: () => busyNow(), // (a const further down)
        need, str, said, APP_DIR,
        // the files the person gave the app (dropped, pasted, picked in the window), and the calls the window may stop by id
        grants: createGrants(), calls: createCalls(),
        get win() { return win; },
        get tray() { return tray; },
        get updates() { return updates; },
        get online() { return online; },
        get unread() { return ctx.unreadNow(); },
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
    const { nowShare, sendNow, lookAtStudio, openShot, liveEvent, checkUnread, setUnread, setViewing, transferList, resumePending } = ctx;

    /**
     * The site could not be reached while signed in: the window shows one quiet banner ('net' { online: false }) and works on
     * from what it has (Studio, the chats kept here); the app looks again every 30 s (then every 2 min), and says when it is
     * back. Signed out nothing is looked for (no network at all)
     */
    let netTimer = null;
    let netTries = 0;
    function setOnline(v) {
        if (online === v) return;
        online = v;
        send('net', { online: v });
        refreshTray();
        clearTimeout(netTimer);
        netTries = 0;
        if (!v) lookForSite();
    }
    function lookForSite() {
        clearTimeout(netTimer);
        netTimer = setTimeout(async () => {
            if (online || !api.signedIn()) return;
            netTries++;
            try { await api.get('/api/v1/auth/me', { timeoutMs: 10_000 }); setOnline(true); live.poke(); } catch (e) { if (e && e.status !== 0) setOnline(true); else lookForSite(); }
        }, netTries < 4 ? 30_000 : 120_000);
        if (netTimer.unref) netTimer.unref();
    }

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
            setUnread(0);
        }
    }

    function signedOut() {
        ctx.uncheckedFiles.clear();
        ctx.stopForSignOut();
        ctx.forgetMedia();
        live.stop();
        nowShare.stop();
        chatCache.clear();
        ctx.grants.clear();
        teamNow.clear();
        setViewing({ screen: '', id: '' });
        setUnread(0);
        sendNow();
        send('signed-out', {});
    }

    // ---------- What the window may ask (src/preload.js lists the same channels; src/main/handlers/*.js answer them) ----------
    const handlers = Object.assign({}, ...HANDLERS.map((make) => make(ctx)));

    // Every channel the preload lists has a handler here and nothing else is answered (test/bridge.test.js checks both lists)
    for (const name of CHANNELS) {
        const fn = handlers[name];
        if (!fn) throw new Error(`no handler for ${name}`);
        // only the app's own window, on its own page (src/main/app/guard.js)
        ipcMain.handle(`m3d:${name}`, guarded(name, fn, () => win, (channel, err, answer) => {
            if (answer.error.status === 0 && answer.error.code === 'network') setOnline(false);
            if (answer.error.status >= 500 && answer.error.code === 'error') reporter.report(channel, err).catch(() => {});
        }));
    }

    // The preload grants the paths of files the person dropped, pasted or picked in the window (trusted events only, from its
    // own isolated world): only those may be sent by path (src/main/net/upload.js)
    ipcMain.on('m3d:grant', (e, paths) => {
        if (!fromAppWindow(e, win) || !Array.isArray(paths) || paths.length > 50) return;
        ctx.grants.grant(paths.filter((p) => typeof p === 'string'));
    });

    // ---------- Window ----------
    function createWindow() {
        const bounds = settings.get('bounds', { width: 1280, height: 820 });
        // the chosen theme (Settings) before the first paint: no light flash in the dark theme, and the title bar follows
        const chosen = settings.get('theme', 'system');
        nativeTheme.themeSource = chosen === 'light' || chosen === 'dark' ? chosen : 'system';
        win = new BrowserWindow({
            ...bounds, minWidth: 960, minHeight: 620, show: false, icon: icon(), title: 'Ybtianke', autoHideMenuBar: true,
            backgroundColor: nativeTheme.shouldUseDarkColors ? '#121314' : '#f2f2f1', // the pages' own --c-bg (base.css)
            webPreferences: {
                preload: path.join(__dirname, '..', 'preload.js'),
                contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false,
                webviewTag: false, navigateOnDragDrop: false, backgroundThrottling: false
            }
        });
        win.removeMenu();
        if (settings.get('maximized', false)) win.maximize();
        const startHidden = process.argv.includes('--hidden') || settings.get('hiddenAfterUpdate', false) === true;
        settings.set('hiddenAfterUpdate', false);
        win.once('ready-to-show', () => { if (!startHidden) win.show(); });
        const remember = () => {
            if (!win.isMaximized() && !win.isMinimized()) settings.set('bounds', win.getBounds());
            settings.set('maximized', win.isMaximized());
        };
        // dragging fires dozens of events a second: one write when it settles
        let rememberTimer = null;
        const rememberSoon = () => { clearTimeout(rememberTimer); rememberTimer = setTimeout(() => { try { remember(); } catch (_) { /* the file may be busy: next time */ } }, 500); };
        win.on('resize', rememberSoon);
        win.on('move', rememberSoon);
        win.on('close', () => { clearTimeout(rememberTimer); try { remember(); } catch (_) { /* as above */ } });
        win.on('focus', () => { win.flashFrame(false); checkUnread(); live.poke(); });
        presence.watch(win);
        // Closing hides it: messages keep coming. Quit from the tray
        win.on('close', (e) => {
            if (quitting) return;
            e.preventDefault();
            win.hide();
            if (!told && Notification.isSupported()) {
                told = true;
                keepNote(new Notification({ title: T().stillRunning, body: T().stillRunningBody, icon: icon() })).show();
            }
        });
        const wc = win.webContents;
        // The window never goes anywhere: links open in the person's browser (the window asks: app.openExternal)
        wc.on('will-navigate', (e, url) => { if (!url.startsWith('app://m3d/')) e.preventDefault(); });
        wc.on('will-redirect', (e, url) => { if (!url.startsWith('app://m3d/')) e.preventDefault(); });
        wc.setWindowOpenHandler(({ url }) => {
            const href = externalUrl(url);
            if (href && !url.startsWith('app:')) shell.openExternal(href).catch((e) => log.write('open', e));
            return { action: 'deny' };
        });
        wc.on('will-attach-webview', (e) => e.preventDefault());
        // the page crashed or was reloaded: whatever call it was in is over (an update may restart the app again), and a crashed
        // page is loaded again
        wc.on('render-process-gone', (_e, d) => {
            ctx.inCall = false;
            reporter.report('window', { message: `window gone: ${d && d.reason}` }).catch(() => {});
            if (d && d.reason !== 'clean-exit' && !quitting && !win.isDestroyed()) setTimeout(() => { if (win && !win.isDestroyed()) win.loadURL('app://m3d/index.html'); }, 1000);
        });
        wc.on('did-start-navigation', (d) => { if (d && d.isMainFrame && !d.isSameDocument) ctx.inCall = false; });
        win.loadURL('app://m3d/index.html');
    }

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

    /** Busy: Studio (Blender) is open, or a transfer is queued or moving (an update waits; quitting asks) */
    const busyNow = () => studio.running() || transferList.busy() || ctx.inCall === true;
    /** One line for the tray: online or not, unread messages, transfers, Studio */
    function statusLine() {
        const t = T();
        const moving = transferList.list().filter((i) => isActive(i.state)).length;
        const parts = [!activeAccount() ? t.offlineTasker : online ? t.online : t.offline];
        const unread = ctx.unreadNow();
        if (unread) parts.push(t.unread(unread));
        if (moving) parts.push(t.transfers(moving));
        if (ctx.studioOpen()) parts.push(t.studioOpen);
        return parts.join(' · ');
    }
    /** A random ID of this install (32 hex), made once; it says nothing about the person or the computer */
    function installId() {
        let id = settings.get('installId', '');
        if (!/^[0-9a-f]{32}$/.test(id)) { id = require('crypto').randomBytes(16).toString('hex'); settings.set('installId', id); }
        return id;
    }
    function quitApp() {
        const moving = transferList.list().filter((i) => isActive(i.state)).length;
        if (moving) {
            const pick = dialog.showMessageBoxSync({ type: 'warning', buttons: [T().quitAnyway, T().keepRunning], defaultId: 1, cancelId: 1, title: 'Ybtianke', message: T().quitWhileMoving(moving) });
            if (pick !== 0) return;
        }
        quitting = true;
        app.quit();
    }
    /** The tray's right-click menu (src/main/app/traymenu.js: the app's own small window, words not pushed right by Windows) */
    function trayItems() {
        return [
            { label: T().open, click: show },
            { label: statusLine(), click: show, muted: true },
            { type: 'separator' },
            ...(updates && updates.ready() ? [{ label: T().restartUpdate, click: () => { updates.install(); } }] : []),
            { label: T().checkUpdates, click: () => { show(); send('open', { screen: 'settings' }); updates && updates.check(true); } },
            { label: T().startAtLogin, checked: startAtLogin(), click: () => setStartAtLogin(!startAtLogin()) },
            { type: 'separator' },
            { label: T().quit, click: quitApp }
        ];
    }
    // an open menu shows the new state (words, unread, update ready) when it changes
    function refreshTray() { if (trayPopup) trayPopup.refresh(); }

    app.on('second-instance', show);
    app.on('before-quit', () => { quitting = true; if (updates) updates.quitting(); live.stop(); studio.stopWatching(); });
    app.on('window-all-closed', () => { if (quitting) app.quit(); });
    app.on('activate', show);
    // Nothing else may open a window or a web view
    app.on('web-contents-created', (_e, contents) => {
        contents.on('will-attach-webview', (ev) => ev.preventDefault());
        contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    });

    app.whenReady().then(async () => {
        if (process.platform === 'win32') app.setAppUserModelId(APP_USER_MODEL_ID);
        // the Start menu says "Ybtianke" (src/main/app/startmenu.js), before any notification makes Electron add its own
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
            // away: the window hidden to the tray (a minimised window may still be in use)
            idle: () => !win || win.isDestroyed() || !win.isVisible(),
            installFailed: () => { quitting = false; }
        });
        tray = new Tray(nativeImage.createFromPath(path.join(APP_DIR, 'build', 'tray.png')));
        tray.setToolTip('Ybtianke');
        tray.on('click', show);
        trayPopup = createTrayMenu({ items: trayItems });
        tray.on('right-click', () => trayPopup.open());
        updates.start();
        setInterval(() => checkUnread(), UNREAD_MS);
    }).catch((err) => {
        dialog.showErrorBox('Ybtianke', String(err && err.stack || err));
        app.exit(1);
    });
}
