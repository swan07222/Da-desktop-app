// @ts-check
'use strict';

// The tray icon: a click shows the window, a right click opens the menu (traymenu.js draws it)

const path = require('path');
const { app, dialog, nativeImage, Tray } = require('electron');
const { isActive } = require('../shared/shots');
const { startAtLogin, setStartAtLogin } = require('./login');
const { createTrayMenu } = require('./traymenu');

/** ctx: what index.js shares → { tray, popup } (popup.refresh() redraws an open menu) */
function createAppTray(ctx) {
    const { T } = ctx;
    const moving = () => ctx.transferList.list().filter((i) => isActive(i.state)).length;
    /** One line for the tray: online or not, unread messages, transfers, Studio */
    function statusLine() {
        const t = T();
        const going = moving();
        const parts = [!ctx.activeAccount() ? t.offlineTasker : ctx.online ? t.online : t.offline];
        const unread = ctx.unreadNow();
        if (unread) parts.push(t.unread(unread));
        if (going) parts.push(t.transfers(going));
        if (ctx.studioOpen()) parts.push(t.studioOpen);
        return parts.join(' · ');
    }
    function quitApp() {
        const going = moving();
        const ask = going ? T().quitWhileMoving(going) : ctx.copying() ? T().quitWhileCopying : ctx.busyWith() === 'sending' ? T().quitWhileSending : '';
        if (ask) {
            const pick = dialog.showMessageBoxSync({ type: 'warning', buttons: [T().quitAnyway, T().keepRunning], defaultId: 1, cancelId: 1, title: 'Ybtianke', message: ask });
            if (pick !== 0) return;
        }
        ctx.quitting = true;
        app.quit();
    }
    /** The tray's right-click menu (backend/app/traymenu.js: the app's own small window, words not pushed right by Windows) */
    function trayItems() {
        return [
            { label: T().open, click: ctx.show },
            { label: statusLine(), click: ctx.show, muted: true },
            { type: 'separator' },
            // the window says what a restart has to wait for, or that it could not start; while it waits, so does this line
            ...(ctx.updates && ctx.updates.ready() ? [{ label: T().updateWaits[ctx.updates.status().waiting] || T().restartUpdate, click: () => { if (!ctx.updates.install()) ctx.show(); } }] : []),
            { label: T().checkUpdates, click: () => { ctx.show(); ctx.send('open', { screen: 'settings' }); ctx.updates && ctx.updates.check(true); } },
            { label: T().startAtLogin, checked: startAtLogin(), click: () => setStartAtLogin(!startAtLogin()) },
            { type: 'separator' },
            { label: T().quit, click: quitApp }
        ];
    }

    const tray = new Tray(nativeImage.createFromPath(path.join(ctx.APP_DIR, 'build', 'tray.png')));
    const popup = createTrayMenu({ items: trayItems });
    tray.setToolTip('Ybtianke');
    tray.on('click', ctx.show);
    tray.on('right-click', () => popup.open());
    return { tray, popup };
}

module.exports = { createAppTray };
