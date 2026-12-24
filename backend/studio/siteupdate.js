// @ts-check
'use strict';

// A newer Ybtianke Studio from the site: is there one, and download and install it (channels studio.updateCheck and
// studio.updateFromSite). Studio's own update does the installing: it checks the signature and keeps the version before

const { compareVersions } = require('../shared/rules');
const { download } = require('../transfers/files');
const { trackTransfer } = require('../transfers/track');

const VERSION_RE = /^\d+\.\d+\.\d+$/;

/** The installed version and the site's newest ({ version, size, url, sha256 }, null when it has none) */
async function newest(api, studio) {
    const current = studio.state().version || '0.0.0';
    const out = await api.get(`/api/v1/app/release?platform=studio&version=${encodeURIComponent(current)}`);
    const l = out && out.latest;
    const latest = l && VERSION_RE.test(String(l.version)) ? { version: String(l.version), size: Number(l.size) || 0, url: String(l.url || ''), sha256: String(l.sha256 || '') } : null;
    return { current, latest, available: Boolean(latest && compareVersions(latest.version, current) > 0) };
}

/** → { current, latest: { version, size } | null, available } */
async function checkStudioUpdate(api, studio) {
    const { current, latest, available } = await newest(api, studio);
    return { current, latest: latest && { version: latest.version, size: latest.size }, available };
}

/**
 * Download it into Studio's folder as a transfer (studio-update-x.y.z.zip, its SHA-256 checked) and install it →
 * { updated: false, current } or { updated: true, version, result }. need(ok, what): the handlers' check of what came in
 */
async function updateStudioFromSite({ api, studio, studioRoot, transferStart, need }) {
    const { current, latest, available } = await newest(api, studio);
    if (!latest || !available) return { updated: false, current };
    need(/^\/app\/download\/studio\/studio-update-\d+\.\d+\.\d+\.zip$/.test(latest.url), 'not a Studio update');
    const name = `studio-update-${latest.version}.zip`;
    await trackTransfer(transferStart, name, (signal, onProgress) => download(api, {
        path: latest.url, dir: studioRoot, name, signal, sha256: latest.sha256, onProgress
    }), { studioUpdate: true });
    return { updated: true, version: latest.version, result: await studio.studioPy('update') };
}

module.exports = { checkStudioUpdate, updateStudioFromSite };
