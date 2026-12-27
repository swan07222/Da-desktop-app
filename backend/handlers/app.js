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
    const { api, settings, live, reporter, transferList, lang, icon, notifyOn, activeAccount, busyWith, need, str, said, APP_DIR } = ctx;
    /** What has to end before the app can go back a version */
    const endFirst = (why) => {
        const [zh, en] = {
            studio: ['请先关闭 Ybtianke Studio，再回到上一个版本。', 'Close Ybtianke Studio first, then go back a version.'],
            call: ['请先结束通话，再回到上一个版本。', 'End the call first, then go back a version.'],
            transfer: ['请等文件传完，再回到上一个版本。', 'Wait until the file transfers end, then go back a version.']
        }[why] || ['请等消息发出，再回到上一个版本。', 'Wait until your message is sent, then go back a version.'];
        return said(409, 'busy', zh, en);
    };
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
            startAtLogin: startAtLogin(), packaged: app.isPackaged, online: ctx.online, netWords: ctx.netWords, unread: ctx.unreadNow(), live: live.online(),
            // the settings could not be read at this start and began again: the sign-in screen says so
            restarted: settings.restarted === true,
            update: ctx.updates ? ctx.updates.status() : null, signedIn: activeAccount(), kept: api.signedIn(),
            last: settings.get('last', { screen: '', id: '' }), pcName: settings.get('pcName', ''), downloadDir: settings.get('downloadDir', ''), reportErrors: settings.get('reportErrors', false) === true
        }),
        /** An error in the window, reported when reports are on ({ message, stack }) */
        'app.reportError': async (o) => reporter.report('window', { message: str(o && o.message, 1000), stack: str(o && o.stack, 4000) }),
        /** Go back to the previous app version (its kept installer runs; the app quits): { version } or null when none is kept */
        'app.goBack': async () => {
            if (!ctx.updates) return null;
            if (busyWith()) throw endFirst(busyWith());
            const out = await ctx.updates.goBack();
            if (out && out.busy) throw endFirst(out.busy);
            if (out && out.unsafe) throw said(500, 'installer', '上一个版本的安装程序没有通过安全检查，未运行。请从网站下载安装。', 'The previous version\'s installer failed its safety check and was not run. Install it from the website instead.');
            if (out && out.failed) throw said(500, 'installer', '无法启动上一个版本的安装程序。请再试一次，或从网站下载安装。', 'The previous version\'s installer could not start. Try again, or install it from the website.');
            return out;
        },
        /** pressed in Settings: signed out, the one request the app makes */
        'app.checkUpdate': async () => (ctx.updates ? ctx.updates.check(true) : null),
        /**
         * "Restart now": true when the update goes in, false when it waits (the status says for what) or could not start; 'later':
         * "Not now", the app does not restart for it. The app quits only once the installer runs (updates.js)
         */
        'app.installUpdate': (what) => {
            if (!ctx.updates || !ctx.updates.ready()) return false;
            if (what === 'later') { ctx.updates.cancel(); return true; }
            return ctx.updates.install();
        },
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
