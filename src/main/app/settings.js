// @ts-check
'use strict';

// The app's own settings, in the user's app-data folder (settings.json): the site's address, start with Windows, the
// window's size. The address a build comes with is in build/site.json (scripts/build.js writes it); the person can change it
// in the tray menu (Server address), for a second site or a test site.

const fs = require('fs');
const path = require('path');
const { renameRetry } = require('../studio/files');

/** A host on this computer (a site run for testing): the only place plain http is taken from in an installed app */
const LOCAL_RE = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\]|[a-z0-9-]+\.localhost)$/i;
/**
 * "http(s)://host[:port]" with no path, or '' when not acceptable. http: false takes plain http only for this computer
 * (an installed app: the sign-in and every file would go over the network unencrypted)
 */
function cleanSite(value, { http = true } = {}) {
    try {
        const u = new URL(String(value || '').trim());
        if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
        if (u.protocol === 'http:' && !http && !LOCAL_RE.test(u.hostname)) return '';
        if (u.username || u.password) return '';
        return u.origin;
    } catch (_) {
        return '';
    }
}

/** The waits before settings.json is written again after a failed write (a virus scanner or a sync tool holding it) */
const SAVE_WAITS = [1000, 5000, 30_000, 120_000];

/**
 * dir: the app-data folder; builtIn: build/site.json; packaged: an installed app (plain http only for this computer).
 * A settings.json that is not a JSON object is kept aside as settings.json.bad and the app starts with none; a write that
 * fails never throws: the values stay in memory and the write is tried again later
 */
function createSettings(dir, builtIn = {}, { packaged = false, onError = (_err) => {} } = {}) {
    const file = path.join(dir, 'settings.json');
    const http = !packaged;
    let data = {};
    let text = null;
    try { text = fs.readFileSync(file, 'utf8'); } catch (_) { text = null; }
    if (text !== null) {
        let v = null;
        try { v = JSON.parse(text); } catch (_) { v = null; }
        if (v && typeof v === 'object' && !Array.isArray(v)) data = v;
        else {
            try { fs.renameSync(file, `${file}.bad`); } catch (_) { /* written over at the next save */ }
            onError(new Error('settings.json was not readable: kept as settings.json.bad'));
        }
    }
    let failures = 0;
    let again = null;
    const save = () => {
        clearTimeout(again);
        again = null;
        try {
            fs.mkdirSync(dir, { recursive: true });
            const tmp = `${file}.part`;
            fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
            renameRetry(tmp, file);
            failures = 0;
        } catch (e) {
            onError(e);
            again = setTimeout(save, SAVE_WAITS[Math.min(failures, SAVE_WAITS.length - 1)]);
            if (again.unref) again.unref();
            failures += 1;
        }
    };
    return {
        site: () => cleanSite(data.siteUrl, { http }) || cleanSite(builtIn.siteUrl, { http }),
        setSite(url) { data.siteUrl = cleanSite(url, { http }); save(); return data.siteUrl; },
        get: (key, fallback) => (key in data ? data[key] : fallback),
        set(key, value) { data[key] = value; save(); },
        /** The address checks of this app (the window's "Server address") */
        clean: (url) => cleanSite(url, { http })
    };
}

/**
 * The address updates come from: the build's own site (build/site.json), never one set in the app (a changed address must not
 * be able to hand out installers). An installed app takes https, or http only on this computer; '' means no updates
 */
function updateSite(builtIn, { packaged = false, fallback = '' } = {}) {
    const own = cleanSite(builtIn && builtIn.siteUrl, { http: !packaged });
    if (own) return own;
    return packaged ? '' : cleanSite(fallback);
}

/** The address a build comes with: build/site.json, if there is one */
function builtInSite(appDir) {
    try { return JSON.parse(fs.readFileSync(path.join(appDir, 'build', 'site.json'), 'utf8')); } catch (_) { return {}; }
}

module.exports = { createSettings, builtInSite, cleanSite, updateSite, LOCAL_RE };
