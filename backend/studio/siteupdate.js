// @ts-check
'use strict';

// A newer Ybtianke Studio on the site: is there one (channel studio.updateCheck), and getting it (studio.updateFromSite).
// Studio is a program of its own and updates itself since 0.8.5 (Da-ybstudio app/main/update.js: it checks the release's
// signature, downloads in the background and installs when its window is closed), so this app only opens it for that and never
// runs an installer of Studio itself. An older Studio, or none, is installed by hand from the site's download page.

const { compareVersions } = require('../shared/rules');

const VERSION_RE = /^\d+\.\d+\.\d+$/;
const UPDATES_ITSELF = '0.8.5';
const PAGE = '/app';

/** The installed Studio: its program's version, or the parts in the folder when those are newer */
function installedVersion(studio) {
    const s = studio.state();
    return [s.bundledVersion, s.version].filter((v) => VERSION_RE.test(String(v || ''))).sort(compareVersions).pop() || '0.0.0';
}

/** → { current, latest: { version, size } | null, available } */
async function checkStudioUpdate(api, studio) {
    const current = installedVersion(studio);
    // 'ybstudio' is Studio's installer; the channel 'studio' (updates of its parts alone) gets nothing any more
    const out = await api.get(`/api/v1/app/release?platform=ybstudio&version=${encodeURIComponent(current)}`);
    const l = out && out.latest;
    const latest = l && VERSION_RE.test(String(l.version)) ? { version: String(l.version), size: Number(l.size) || 0 } : null;
    return { current, latest, available: Boolean(latest && compareVersions(latest.version, current) > 0) };
}

/**
 * Get it: { updated: false, current } when there is nothing newer, { opened: true, version } when Studio was opened to update
 * itself, { page, version } when it has to be downloaded by hand from that page of the site
 * @param {{ api: any, studio: any, [more: string]: any }} options
 */
async function updateStudioFromSite({ api, studio }) {
    const { current, latest, available } = await checkStudioUpdate(api, studio);
    if (!latest || !available) return { updated: false, current };
    const opened = compareVersions(current, UPDATES_ITSELF) >= 0 && await studio.openProgram();
    return { updated: false, version: latest.version, ...(opened ? { opened: true } : { page: PAGE }) };
}

module.exports = { checkStudioUpdate, updateStudioFromSite };
