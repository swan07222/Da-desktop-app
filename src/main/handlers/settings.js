// @ts-check
'use strict';

// The window asks: the settings (app.set*: the site, language, notifications, start at login, this PC's name, error reports, the screen shown)

const fs = require('fs');
const path = require('path');
const { app, nativeTheme } = require('electron');
const { cleanSite } = require('../app/settings');
const { validId } = require('../shared/rules');
const { setStartAtLogin } = require('../app/login');
const { ApiError } = require('../net/api');

module.exports = (ctx) => {
    const { api, settings, studio, lang, notifyOn, signedOut, setViewing, refreshTray, need, str } = ctx;
    return {
        /**
         * What the window shows now ({ screen, id }: e.g. { screen: 'chats', id: <conversation> }): reopened there next time,
         * and no notification for the chat being read
         */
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
        /** Send error reports to the site (off by default) */
        'app.setReportErrors': (on) => { settings.set('reportErrors', on === true); return on === true; },
        /** A new site address: kept when a Ybtianke site answers there */
        'app.setSite': async (value) => {
            // an installed app takes https, or http only on this computer (settings.clean)
            const site = settings.clean ? settings.clean(value) : cleanSite(value);
            need(site, 'not an address (https only)');
            let ok = false;
            try {
                const r = await fetch(`${site}/api/v1/app/release?platform=windows`, { headers: api.clientHeaders(), signal: AbortSignal.timeout(10_000) });
                ok = r.ok && (await r.json()).ok === true;
            } catch (_) { ok = false; }
            if (!ok) throw new ApiError(0, 'not-model3d', 'not a Ybtianke site');
            if (site !== settings.site()) {
                ctx.transferList.cancelAll();
                settings.set('pendingDownloads', {});
                await api.logout();
                signedOut();
            }
            settings.setSite(site);
            return { site };
        },
        /** light, dark or system: kept, so the next start paints the right colour before the page loads, and the native title bar follows */
        'app.setTheme': (v) => { const t = v === 'light' || v === 'dark' ? v : 'system'; settings.set('theme', t); nativeTheme.themeSource = t; return t; },
        'app.setLang': (v) => { settings.set('lang', v === 'en' ? 'en' : 'zh'); refreshTray(); return lang(); },
        'app.setNotify': (v) => { settings.set('notify', Boolean(v)); return notifyOn(); },
        'app.setStartAtLogin': (v) => setStartAtLogin(Boolean(v)),
    };
};
