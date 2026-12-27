// @ts-check
'use strict';

// The app's one window: locked down (sandbox, no Node, never leaves app://m3d), its size kept, closing it hides it to the tray

const path = require('path');
const { nativeTheme, BrowserWindow, Notification, screen, shell } = require('electron');
const { externalUrl } = require('../shared/rules');
const { keepNote } = require('./notes');
const { placeOn } = require('./bounds');
const { keepPage } = require('./page');

/** "Still running" is said once, the first time the window is closed to the tray */
let told = false;

/** The app's window, on its own page. ctx: what index.js shares; presence: online for the others while it is in front */
function createAppWindow(ctx, presence) {
    const { settings, icon, T, log, live } = ctx;
    const bounds = placeOn(settings.get('bounds', null), screen.getAllDisplays().map((d) => d.workArea));
    // the chosen theme (Settings) before the first paint: no light flash in the dark theme, and the title bar follows
    const chosen = settings.get('theme', 'system');
    nativeTheme.themeSource = chosen === 'light' || chosen === 'dark' ? chosen : 'system';
    const win = new BrowserWindow({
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
    // after an update that was installed while the app was hidden, only when the installer itself starts it (--updated): a start
    // by hand always shows the window
    const startHidden = process.argv.includes('--hidden') || process.argv.includes('--self-check')
        || (process.argv.includes('--updated') && settings.get('hiddenAfterUpdate', false) === true);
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
    win.on('focus', () => { win.flashFrame(false); ctx.checkUnread(); live.poke(); });
    presence.watch(win);
    // Closing hides it: messages keep coming. Quit from the tray
    win.on('close', (e) => {
        if (ctx.quitting) return;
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
    keepPage(win, ctx); // (loads it)
    return win;
}

module.exports = { createAppWindow };
