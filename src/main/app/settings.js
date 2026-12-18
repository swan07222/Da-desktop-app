'use strict';

// The app's own settings, in the user's app-data folder (settings.json): the site's address, start with Windows, the
// window's size. The address a build comes with is in build/site.json (scripts/build.js writes it); the person can change it
// in the tray menu (Server address), for a second site or a test site.

const fs = require('fs');
const path = require('path');

/** "http(s)://host[:port]" with no path, or '' when not acceptable */
function cleanSite(value) {
    try {
        const u = new URL(String(value || '').trim());
        if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
        if (u.username || u.password) return '';
        return u.origin;
    } catch (_) {
        return '';
    }
}

function createSettings(dir, builtIn = {}) {
    const file = path.join(dir, 'settings.json');
    let data = {};
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (_) { data = {}; }
    const save = () => {
        fs.mkdirSync(dir, { recursive: true });
        const tmp = `${file}.part`;
        fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
        fs.renameSync(tmp, file);
    };
    return {
        site: () => cleanSite(data.siteUrl) || cleanSite(builtIn.siteUrl),
        setSite(url) { data.siteUrl = cleanSite(url); save(); return data.siteUrl; },
        get: (key, fallback) => (key in data ? data[key] : fallback),
        set(key, value) { data[key] = value; save(); }
    };
}

/** The address a build comes with: build/site.json, if there is one */
function builtInSite(appDir) {
    try { return JSON.parse(fs.readFileSync(path.join(appDir, 'build', 'site.json'), 'utf8')); } catch (_) { return {}; }
}

module.exports = { createSettings, builtInSite, cleanSite };
