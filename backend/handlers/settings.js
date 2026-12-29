// @ts-check
'use strict';

// The window asks: the settings (app.set*: the site, language, notifications, start at login, this PC's name, error reports, the screen shown)

const fs = require('fs');
const path = require('path');
const { nativeTheme } = require('electron');
const { validId } = require('../shared/rules');
const { setStartAtLogin } = require('../app/login');
const { builtInSite } = require('../app/settings');
const { ApiError } = require('../net/api');

module.exports = (ctx) => {
    const { api, settings, studio, lang, notifyOn, signedOut, setViewing, refreshTray, str, said, APP_DIR } = ctx;
    return {
        /**
         * What the window shows now ({ screen, id }: e.g. { screen: 'chats', id: <conversation> }): reopened there next time,
         * and no notification for the chat being read
         */
        /** The role chosen in the window's switcher ('': none): the site's pages come with that role's menu */
        'app.setView': (v) => {
            api.setView(/^(admin|review|leader|tasker|client)$/.test(String(v)) ? String(v) : '');
            return true;
        },
        'app.setLast': (o) => {
            const v = { screen: /^[a-z-]{1,30}$/.test(String(o && o.screen || '')) ? String(o.screen) : '', id: validId(String(o && o.id || '')) ? String(o.id) : '' };
            setViewing(v);
            settings.set('last', v);
            return true;
        },
        /** "This PC is for: <name>" (optional, up to 60 characters): kept, and given to Studio for its USB hand-in (app/settings/pc.json) */
        'app.setPcName': (name) => {
            const v = str(name, 60).replace(/[\x00-\x1f]/g, '').trim();
            settings.set('pcName', v);
            try {
                fs.mkdirSync(studio.settings, { recursive: true });
                const file = path.join(studio.settings, 'pc.json');
                fs.writeFileSync(`${file}.part`, JSON.stringify({ name: v, at: new Date().toISOString() }));
                fs.renameSync(`${file}.part`, file);
            } catch (_) { /* Studio then names its hand-in without it */ }
            return v;
        },
        /** Another folder for downloads, picked by the person → the folder in use ('' when none is chosen yet) */
        'app.chooseDownloads': async () => await ctx.downloadDir(true) || settings.get('downloadDir', ''),
        /** Send error reports to the site (off by default) */
        'app.setReportErrors': (on) => { settings.set('reportErrors', on === true); return on === true; },
        /** A new site address: kept when a Ybtianke site answers there. An app built for a site stays with it (its own address is always taken) */
        'app.setSite': async (value) => {
            // an installed app takes https, or http only on this computer (settings.clean)
            const site = settings.clean(value);
            if (!site) throw said(400, 'not-an-address', '请输入以 https:// 开头的网站地址。', 'Enter a site address that starts with https://.');
            const own = settings.clean(builtInSite(APP_DIR).siteUrl);
            if (own && site !== own) throw said(403, 'built-in', '这个安装包的网站地址是固定的，不能更改。', 'This app was made for one site: its address cannot be changed.');
            let ok = false;
            try {
                const r = await ctx.fetch(`${site}/api/v1/app/release?platform=windows`, { headers: api.clientHeaders(), signal: AbortSignal.timeout(10_000) });
                ok = r.ok && (await r.json()).ok === true;
            } catch (_) { ok = false; }
            if (!ok) throw new ApiError(0, 'not-model3d', 'not a Ybtianke site');
            if (site !== settings.site()) {
                const logout = api.logout();
                signedOut();
                settings.setSite(site);
                await logout;
            }
            return { site };
        },
        /** light, dark or system: kept, so the next start paints the right colour before the page loads, and the native title bar follows */
        'app.setTheme': (v) => { const t = v === 'light' || v === 'dark' ? v : 'system'; settings.set('theme', t); nativeTheme.themeSource = t; return t; },
        'app.setLang': (v) => { settings.set('lang', v === 'en' ? 'en' : 'zh'); refreshTray(); return lang(); },
        'app.setNotify': (v) => { settings.set('notify', Boolean(v)); return notifyOn(); },
        'app.setStartAtLogin': (v) => setStartAtLogin(Boolean(v)),
    };
};
