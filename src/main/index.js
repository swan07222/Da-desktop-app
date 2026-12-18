'use strict';

// Model3D desktop app: its own window and screens (src/renderer, React), connected to the website through its API only.
// No web page of the site is shown and nothing runs a local server: this main process makes every network call
// (src/main/net/api.js, live.js, files.js) and the window asks for what it needs through a small bridge (src/preload.js →
// src/main/handlers/*.js, one file per area, registered below). What a browser tab cannot do is here too: the tray (closing
// keeps it running, so messages still come), native notifications, the unread count on the taskbar, downloads and uploads
// that resume, and updates from the site.
// One app with Model3D Studio inside (MERGE.md): signed out it is the offline tasker (the Studio home, no network at all);
// signed in it is also chat, calls and meetings, shots to and from Studio, and the live task situation (src/main/studio/nowshare.js).

// This file: start-up, the shared things the handlers use (ctx), the IPC loop, the window, the tray.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { app, nativeTheme, BrowserWindow, Tray, Menu, Notification, shell, ipcMain, nativeImage, dialog, protocol, safeStorage, session, desktopCapturer } = require('electron');
const { createSettings, builtInSite } = require('./app/settings');
const { externalUrl } = require('./shared/rules');
const { createUpdates } = require('./updates/updates');
const textsFor = require('./app/texts');
const { createApi, ApiError } = require('./net/api');
const { createSessionStore } = require('./net/session-store');
const { createLive } = require('./net/live');
const { download, PieceError } = require('./transfers/files');
const { CHANNELS } = require('./app/channels');
const { createStudio } = require('./studio/studio');
const { createReview } = require('./studio/review');
const { hintOf } = require('./shared/hints');
const { createTeamNow } = require('./team/teamnow');
const { createChatCache } = require('./chat/chatcache');
const { createReporter } = require('./app/reporter');
const { need, str, said } = require('./shared/helpers');
const { createStudioOpen } = require('./studio/studioopen');
const { createAlerts } = require('./app/alerts');
const { createTransferFlow } = require('./transfers/transferflow');
const { createWorkFlow } = require('./work/workflow');
const { MEDIA_ASKS, createProtocol } = require('./app/protocol');
const { startAtLogin, setStartAtLogin } = require('./app/login');

// The window's calls, one file per area: each exports (ctx) => ({ 'channel.name': handler, … })
const HANDLERS = ['app', 'settings', 'auth', 'chat', 'work', 'studio', 'team', 'briefs', 'site', 'transfer'].map((n) => require(`./handlers/${n}`));

const APP_DIR = path.join(__dirname, '..', '..');
const UNREAD_MS = 60_000;
// Windows groups taskbar buttons by this ID: the installer's shortcuts (package.json build.appId), the app and Studio share it
const APP_USER_MODEL_ID = 'cn.model3d.desktop';   // package.json build.appId: electron-builder drops the build section from the installed package.json

// The window's pages come from app://m3d/ (the built files in src/renderer/dist), never from the network
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: false, stream: true } }]);

// development only: MODEL3D_USER_DATA is another data folder, so a test run works beside the installed app (its own sign-in,
// settings and single-instance lock). The installed app ignores it
if (!app.isPackaged && process.env.MODEL3D_USER_DATA) app.setPath('userData', path.resolve(process.env.MODEL3D_USER_DATA));

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    let win = null;
    let tray = null;
    let quitting = false;
    let told = false;
    let online = true;
    let updates = null;
    const settings = createSettings(app.getPath('userData'), builtInSite(APP_DIR));
    const lang = () => (settings.get('lang', 'zh') === 'en' ? 'en' : 'zh');
    const T = () => textsFor(lang());
    const icon = () => nativeImage.createFromPath(path.join(APP_DIR, 'build', 'icon.png'));
    const notifyOn = () => settings.get('notify', true) !== false;
    const send = (channel, data) => { if (win && !win.isDestroyed()) win.webContents.send('m3d:event', channel, data); };

    // Model3D Studio: Documents\Model3D Studio (MODEL3D_DOCUMENTS stands in for Documents, for tests), set up from the copy
    // the installer carries (resources/studio/app; a development run uses studio/dist, or MODEL3D_STUDIO_APP)
    const studioRoot = path.join(process.env.MODEL3D_DOCUMENTS || app.getPath('documents'), 'Model3D Studio');
    const studioSource = process.env.MODEL3D_STUDIO_APP
        || (app.isPackaged ? path.join(process.resourcesPath, 'studio', 'app') : path.join(APP_DIR, 'studio', 'dist', 'Model3D-Offline-Studio', 'app'));
    let studioError = null;
    let blenderSeen = { pid: 0, is: false, at: 0 };
    const studio = createStudio({
        root: studioRoot,
        source: fs.existsSync(path.join(studioSource, 'version.json')) ? studioSource : '',
        onChange: () => send('studio', { changed: true }),
        onExit: () => lookAtStudio(),
        // Studio's windows join the app's taskbar button (studio/addon/model3d_studio/taskbar.py)
        window: { id: APP_USER_MODEL_ID, exe: app.isPackaged ? process.execPath : '', name: 'Ybtianke' },
        keep: {
            get: (k, d) => settings.get(k, d),
            set: (k, v) => settings.set(k, v),
            /** a Studio started by an app that has quit since: still there when its id is a running blender.exe */
            isBlender: (pid) => {
                if (blenderSeen.pid === pid && Date.now() - blenderSeen.at < 10_000) return blenderSeen.is;
                let is = false;
                try {
                    is = /blender\.exe/i.test(execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 5000 }));
                } catch (_) { /* not there */ }
                blenderSeen = { pid, is, at: Date.now() };
                return is;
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
    const review = createReview({ api, studio: { ...studio, open: (pkg) => openShot(pkg) }, root: studioRoot, download, lang });
    const chatCache = createChatCache(app.getPath('userData'), safeStorage);
    const teamNow = createTeamNow({ get: () => api.get('/api/v1/app/now'), onChange: (v) => send('team-now', v) });
    const reporter = createReporter({
        on: () => settings.get('reportErrors', false) === true, signedIn: () => activeAccountSafe(),
        post: (body) => api.post('/api/v1/app/errors', body, { timeoutMs: 15_000 }),
        version: app.getVersion(), os: process.platform === 'win32' ? 'Windows' : process.platform, home: app.getPath('home')
    });
    const activeAccountSafe = () => { try { return activeAccount(); } catch (_) { return false; } };
    // an error nothing caught: written to logs/main.log in the app's data (the last 1 MB), and reported when reporting is on
    const crashLog = path.join(app.getPath('userData'), 'logs', 'main.log');
    const crashed = (kind) => (err) => {
        const line = `${new Date().toISOString()} ${kind} ${err && err.stack ? err.stack : String(err)}\n`;
        try {
            fs.mkdirSync(path.dirname(crashLog), { recursive: true });
            if ((fs.statSync(crashLog, { throwIfNoEntry: false })?.size || 0) > 1024 * 1024) fs.renameSync(crashLog, `${crashLog}.old`);
            fs.appendFileSync(crashLog, line);
        } catch (_) { /* nowhere to write */ }
        reporter.report('main', err).catch(() => {});
    };
    process.on('uncaughtException', crashed('uncaught'));
    process.on('unhandledRejection', crashed('unhandled-rejection'));
    const live = createLive({
        site: () => settings.site(), api,
        onEvent: (event, data) => liveEvent(event, data),
        onState: (up) => { send('live-state', up); if (up) setOnline(true); }
    });

    const activeAccount = () => { const a = api.account(); return Boolean(a && a.status === 'active' && api.signedIn()); };

    // ---------- What the handlers and the helper modules share ----------
    const ctx = {
        api, settings, studio, studioRoot, review, chatCache, teamNow, reporter, live,
        lang, T, icon, notifyOn, send, show, activeAccount, accountChanged, signedOut, refreshTray, trayMenu,
        busyNow: () => busyNow(), // (a const further down)
        need, str, said, APP_DIR,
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
        if (tray) tray.setContextMenu(trayMenu());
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
        // a forced sign-out too: nothing of this account's queue may run now; downloads part-way keep their part file and are
        // carried on at this account's next sign-in (Sign out and a new site address forget them: handlers/auth, settings)
        ctx.stopForSignOut();
        ctx.forgetMedia();
        live.stop();
        nowShare.stop();
        chatCache.clear();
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
        ipcMain.handle(`m3d:${name}`, async (e, ...args) => {
            if (!win || e.sender !== win.webContents || !String(e.senderFrame?.url || '').startsWith('app://m3d/')) return { ok: false, error: { status: 403, code: 'forbidden', message: 'forbidden' } };
            try {
                const value = await fn(...args);
                return { ok: true, value: value === undefined ? null : value };
            } catch (err) {
                const status = err instanceof ApiError || err instanceof PieceError ? err.status : 500;
                const code = err instanceof ApiError ? err.code : 'error';
                if (status === 0 && code === 'network') setOnline(false);
                const words = err && typeof err.zh === 'string' && typeof err.en === 'string' ? { zh: err.zh, en: err.en } : {};
                if (status >= 500 && !(err instanceof ApiError)) reporter.report(name, err).catch(() => {});
                return { ok: false, error: { status, code, message: String(err && (err.said || err.message) || 'error').slice(0, 1000), retryAfter: err && err.retryAfter, ...words, hint: hintOf(err), ...(err && err.data && typeof err.data.page === 'string' ? { page: err.data.page } : {}) } };
            }
        });
    }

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
        // Closing hides it: messages keep coming. Quit from the tray
        win.on('close', (e) => {
            if (quitting) return;
            e.preventDefault();
            win.hide();
            if (!told && Notification.isSupported()) {
                told = true;
                new Notification({ title: T().stillRunning, body: T().stillRunningBody, icon: icon() }).show();
            }
        });
        const wc = win.webContents;
        // The window never goes anywhere: links open in the person's browser (the window asks: app.openExternal)
        wc.on('will-navigate', (e, url) => { if (!url.startsWith('app://m3d/')) e.preventDefault(); });
        wc.on('will-redirect', (e, url) => { if (!url.startsWith('app://m3d/')) e.preventDefault(); });
        wc.setWindowOpenHandler(({ url }) => {
            const href = externalUrl(url);
            if (href && !url.startsWith('app:')) shell.openExternal(href);
            return { action: 'deny' };
        });
        wc.on('will-attach-webview', (e) => e.preventDefault());
        wc.on('render-process-gone', (_e, d) => { reporter.report('window', { message: `window gone: ${d && d.reason}` }).catch(() => {}); });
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
        const moving = transferList.list().filter((i) => ['queued', 'running', 'retry'].includes(i.state)).length;
        const parts = [!activeAccount() ? t.offlineTasker : online ? t.online : t.offline];
        const unread = ctx.unreadNow();
        if (unread) parts.push(t.unread(unread));
        if (moving) parts.push(t.transfers(moving));
        if (ctx.studioOpen()) parts.push(t.studioOpen);
        return parts.join(' · ');
    }
    function quitApp() {
        const moving = transferList.list().filter((i) => ['queued', 'running', 'retry'].includes(i.state)).length;
        if (moving) {
            const pick = dialog.showMessageBoxSync({ type: 'warning', buttons: [T().quitAnyway, T().keepRunning], defaultId: 1, cancelId: 1, title: 'Ybtianke', message: T().quitWhileMoving(moving) });
            if (pick !== 0) return;
        }
        quitting = true;
        app.quit();
    }
    function trayMenu() {
        return Menu.buildFromTemplate([
            { label: T().open, click: show },
            { label: statusLine(), click: show },
            { type: 'separator' },
            ...(updates && updates.ready() ? [{ label: T().restartUpdate, click: () => { updates.install(); } }] : []),
            { label: T().checkUpdates, click: () => { show(); send('open', { screen: 'settings' }); updates && updates.check(true); } },
            { label: T().startAtLogin, type: 'checkbox', checked: startAtLogin(), click: (item) => setStartAtLogin(item.checked) },
            { type: 'separator' },
            { label: T().quit, click: quitApp }
        ]);
    }
    function refreshTray() { if (tray) tray.setContextMenu(trayMenu()); }

    app.on('second-instance', show);
    app.on('before-quit', () => { quitting = true; if (updates) updates.quitting(); live.stop(); studio.stopWatching(); });
    app.on('window-all-closed', () => { if (quitting) app.quit(); });
    app.on('activate', show);
    // Nothing else may open a window or a web view
    app.on('web-contents-created', (_e, contents) => {
        contents.on('will-attach-webview', (ev) => ev.preventDefault());
        contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    });

    app.whenReady().then(() => {
        if (process.platform === 'win32') app.setAppUserModelId(APP_USER_MODEL_ID);
        protocol.handle('app', ctx.serveUi);
        // The camera, the microphone and the screen for calls, to the app's own window (app://m3d) only, and no other
        // permission (notifications come from this process)
        session.defaultSession.setPermissionRequestHandler((wc, p, done) => done(MEDIA_ASKS.includes(p) && ctx.isAppWindow(wc)));
        session.defaultSession.setPermissionCheckHandler((wc, p) => MEDIA_ASKS.includes(p) && ctx.isAppWindow(wc));
        session.defaultSession.setDevicePermissionHandler(() => false);
        // sharing the screen in a call: the first whole screen (Electron has no picker of its own)
        session.defaultSession.setDisplayMediaRequestHandler((request, done) => {
            if (!win || win.isDestroyed() || !String(request.securityOrigin || '').startsWith('app://m3d')) return done({});
            desktopCapturer.getSources({ types: ['screen'] }).then((sources) => done(sources[0] ? { video: sources[0] } : {}), () => done({}));
        });
        // The window loads nothing from the network itself, but the media server of a call it joined
        session.defaultSession.webRequest.onBeforeRequest((details, done) => done({ cancel: !ctx.mayLoad(details.url) }));
        createWindow();
        // Model3D Studio: the folders, and the app inside it from the installer when its version differs
        studio.setup().then(() => { studioError = null; send('studio', { changed: true }); }, (err) => {
            studioError = { zh: err.zh || String(err.message || err), en: err.en || String(err.message || err) };
            send('studio', { changed: true });
        });
        studio.watch((now) => ctx.watched(now));
        lookAtStudio();
        setInterval(lookAtStudio, 5000);
        updates = createUpdates({
            site: () => settings.site(),
            release: (pressed) => api.get(`/api/v1/app/release?platform=windows&version=${encodeURIComponent(app.getVersion())}`, { anyway: Boolean(pressed) }),
            may: activeAccount,
            texts: T, icon,
            onChange: (status) => { send('update', status); if (tray) tray.setContextMenu(trayMenu()); },
            // installed while hidden in the tray: the new version starts hidden too (the installer starts it without --hidden)
            beforeInstall: () => { quitting = true; settings.set('hiddenAfterUpdate', !win || win.isDestroyed() || !win.isVisible()); },
            busy: busyNow,
            // away: the window hidden to the tray (a minimised window may still be in use)
            idle: () => !win || win.isDestroyed() || !win.isVisible(),
            installFailed: () => { quitting = false; }
        });
        tray = new Tray(nativeImage.createFromPath(path.join(APP_DIR, 'build', 'tray.png')));
        tray.setToolTip('Ybtianke');
        tray.setContextMenu(trayMenu());
        tray.on('click', show);
        updates.start();
        setInterval(() => checkUnread(), UNREAD_MS);
    }).catch((err) => {
        dialog.showErrorBox('Ybtianke', String(err && err.stack || err));
        app.exit(1);
    });
}
