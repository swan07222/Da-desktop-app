// @ts-check
'use strict';

// The app's own settings, in the user's app-data folder (desktop.sqlite): the site's address, start with Windows, the
// window's size. The address a build comes with is in build/site.json (scripts/build.js writes it); the person can change it
// in the tray menu (Server address), for a second site or a test site.

const fs = require('fs');
const path = require('path');
const { DATABASE, withDatabase, transaction, damaged, setAside } = require('./database');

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

/** Retry a busy database without blocking the window. */
const SAVE_WAITS = [1000, 5000, 30_000, 120_000];

/**
 * dir: the app-data folder; builtIn: build/site.json; packaged: an installed app (plain http only for this computer).
 * Read the profile before resuming a session. Never guess the server if the profile cannot be read: a broken database is put
 * aside with the kept sign-in, so the person signs in again instead of having an app that never opens (restarted: said once
 * in the window). fresh: nothing was kept from before (a first start). Failed writes stay in memory and are retried
 * together, including changes to other keys.
 */
function createSettings(dir, builtIn = {}, { packaged = false, onError = (_err) => {} } = {}) {
    const http = !packaged;
    const data = Object.create(null);
    const read = () => withDatabase(dir, db => {
        for (const row of db.prepare('SELECT key, value FROM settings').all()) {
            try { data[row.key] = JSON.parse(row.value); } catch (err) {
                if (row.key === 'siteUrl') throw Object.assign(err, { unreadable: true });
                onError(new Error(`setting ${row.key} was not readable: left at its default`));
            }
        }
    }, onError);
    let fresh = ![DATABASE, 'settings.json'].some((name) => fs.existsSync(path.join(dir, name)));
    let restarted = false;
    try { read(); } catch (err) {
        if (!damaged(err) && !err.unreadable) throw err;
        onError(err);
        setAside(dir);
        fresh = true;
        restarted = true;
        for (const key of Object.keys(data)) delete data[key];
        read();
    }
    const pending = new Set();
    let failures = 0;
    let again = null;
    const save = () => {
        clearTimeout(again);
        again = null;
        try {
            withDatabase(dir, db => transaction(db, () => {
                const put = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
                for (const key of pending) {
                    if (data[key] === undefined) db.prepare('DELETE FROM settings WHERE key = ?').run(key);
                    else put.run(key, JSON.stringify(data[key]));
                }
            }));
            pending.clear();
            failures = 0;
        } catch (e) {
            onError(e);
            again = setTimeout(save, SAVE_WAITS[Math.min(failures, SAVE_WAITS.length - 1)]);
            if (again.unref) again.unref();
            failures += 1;
        }
    };
    function set(key, value) {
        data[key] = value;
        pending.add(key);
        save();
    }
    return {
        fresh, restarted,
        site: () => cleanSite(data.siteUrl, { http }) || cleanSite(builtIn.siteUrl, { http }),
        setSite(url) { set('siteUrl', cleanSite(url, { http })); return data.siteUrl; },
        get: (key, fallback) => (key in data ? data[key] : fallback),
        set,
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

/** The language of a first start: the first of Windows' languages the app has; English when it has none of them */
function languageOf(preferred) {
    const known = (preferred || []).map((l) => (/^zh\b/i.test(l) ? 'zh' : /^en\b/i.test(l) ? 'en' : '')).find(Boolean);
    return known || 'en';
}

/** The address a build comes with: build/site.json, if there is one */
function builtInSite(appDir) {
    try { return JSON.parse(fs.readFileSync(path.join(appDir, 'build', 'site.json'), 'utf8')); } catch (_) { return {}; }
}

module.exports = { createSettings, builtInSite, cleanSite, updateSite, languageOf, LOCAL_RE };
