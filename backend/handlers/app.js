// @ts-check
'use strict';

// The window asks: app.* (info, alerts, error reports, updates, the browser, the file manager, retry)

const { app, Notification, shell } = require('electron');
const { builtInSite } = require('../app/settings');
const { externalUrl } = require('../shared/rules');
const { startAtLogin } = require('../app/login');
const { keepNote } = require('../app/notes');
const { opened } = require('../shared/helpers');

module.exports = (ctx) => {
    const { api, settings, live, reporter, transferList, lang, icon, notifyOn, activeAccount, busyNow, need, str, said, APP_DIR } = ctx;
    return {
        /** Something that needs the person now (a call ringing, someone asking to join): a desktop note and the taskbar
         *  flashing, when the window is not in front; a click brings the window back */
        'app.alert': (title, body) => {
            if (ctx.win && !ctx.win.isDestroyed() && ctx.win.isVisible() && ctx.win.isFocused()) return false;
            if (ctx.win && !ctx.win.isDestroyed()) ctx.win.flashFrame(true);
            if (!notifyOn() || !Notification.isSupported()) return false;
            const n = keepNote(new Notification({ title: str(title, 120) || 'Ybtianke', body: str(body, 200), icon: icon() }));
            n.on('click', () => { if (ctx.win && !ctx.win.isDestroyed()) { ctx.win.show(); ctx.win.focus(); } });
            n.show();
            return true;
        },
        'app.info': () => ({
            transferLimit: transferList.limit(), version: app.getVersion(), site: settings.site(), builtIn: Boolean(builtInSite(APP_DIR).siteUrl), lang: lang(), notify: notifyOn(),
            startAtLogin: startAtLogin(), packaged: app.isPackaged, online: ctx.online, unread: ctx.unreadNow(), live: live.online(),
            update: ctx.updates ? ctx.updates.status() : null, signedIn: activeAccount(), kept: api.signedIn(),
            last: settings.get('last', { screen: '', id: '' }), pcName: settings.get('pcName', ''), reportErrors: settings.get('reportErrors', false) === true
        }),
        /** An error in the window, reported when reports are on ({ message, stack }) */
        'app.reportError': async (o) => reporter.report('window', { message: str(o && o.message, 1000), stack: str(o && o.stack, 4000) }),
        /** Go back to the previous app version (its kept installer runs; the app quits): { version } or null when none is kept */
        'app.goBack': async () => {
            if (!ctx.updates) return null;
            if (busyNow()) throw said(409, 'busy', '请先关闭 Studio 并等传输完成。', 'Close Studio and let the transfers finish first.');
            const out = await ctx.updates.goBack();
            if (out && out.busy) throw said(409, 'busy', '请先关闭 Studio 并等传输完成。', 'Close Studio and let the transfers finish first.');
            if (out && out.unsafe) throw said(500, 'installer', '上一个版本的安装程序没有通过安全检查，未运行。请从网站下载安装。', 'The previous version\'s installer failed its safety check and was not run. Install it from the website instead.');
            if (out && out.failed) throw said(500, 'installer', '无法启动上一个版本的安装程序。', 'The previous version\'s installer could not start.');
            if (out && out.version) ctx.quitting = true;
            return out;
        },
        /** pressed in Settings: signed out, the one request the app makes */
        'app.checkUpdate': async () => (ctx.updates ? ctx.updates.check(true) : null),
        // install() sets quitting itself (beforeInstall) only when it really installs: a busy app keeps hiding to the tray
        'app.installUpdate': () => (ctx.updates && ctx.updates.ready() ? ctx.updates.install() : false),
        /** The window is in a call (or not): an update never restarts the app under a call */
        'app.setInCall': (on) => { ctx.inCall = on === true; return true; },
        'app.openExternal': async (url) => {
            const href = externalUrl(url, settings.site());
            need(href, 'not a web address');
            return opened(shell.openExternal, href);
        },
        'app.showItem': (file) => {
            const known = transferList.list().some((t) => t.path === file);
            need(known, 'unknown file');
            shell.showItemInFolder(file);
            return true;
        },
        /** The window's "Retry" on the offline banner */
        'app.retry': async () => {
            live.poke();
            await api.get('/api/v1/auth/me');
            return true;
        },
    };
};
