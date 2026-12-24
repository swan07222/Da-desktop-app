// @ts-check
'use strict';

// Updates from the site, not a store: electron-updater reads /app/download/windows/latest.yml (published with the installer
// by the site's backend/scripts/app-release.js), downloads in the background, checks the file's sha512 from latest.yml, and
// installs when the app next quits. An update the site marks required (GET /api/v1/app/release: its minVersion is above this
// version) is installed at once.
// Checked at start and every 4 hours while signed in, and from Settings ("Check for updates"); the window shows where it stands
// (status()). Signed out the app is an offline tasker and makes no request: then only when the person presses the button.
// The feed is the build's own site (build/site.json, https in an installed app), never an address set in the app
// (backend/app/settings.js updateSite).
// Never while Ybtianke Studio (Blender) is open or a download or upload runs (busy()): a ready update waits, a required one
// is installed as soon as nothing is busy, and quitting while busy does not install it.
// Signed: a download is installed only when its sha256 matches the site's release and that release carries a good signature
// from the build PC (./signature.js); until then nothing installs, not even on quit. A version the site has pulled
// (downgrade: true) is replaced by the one before it.
// Going back: every installer downloaded is kept in <userData>/installers (the two newest); "Go back to the previous version"
// (goBack) runs the newest one older than this version, after the same signature and sha256 check as a download, against the
// release kept with it. An installer with no signed release kept (the very first one installed, or one kept by an app that
// did not keep releases) is not offered: going back is then by hand, from the site's download page.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { app, Notification } = require('electron');
const { autoUpdater } = require('electron-updater');
const { compareVersions } = require('../shared/rules');
const { keepInstaller, previousInstaller, keptRelease } = require('./installers');
const { keepNote } = require('../app/notes');
const { checkDownload, signatureGood } = require('./signature');

const EVERY_MS = 4 * 3600e3;
const BUSY_WAIT_MS = 30_000;
/** The kept installer of the version before, run as electron-updater runs an update: no pages, the app started after it */
const GO_BACK_ARGS = ['/S', '--force-run'];
/**
 * site(): the site's address; release(): GET /api/v1/app/release for this version (through the app's API client);
 * texts(), icon(); onChange(status): tell the window and the tray; beforeInstall(): the app is about to quit for it
 */
function createUpdates({ site, release, texts, icon, onChange, beforeInstall, installFailed = () => {}, may = () => true, busy = () => false, idle = () => false, log = (_err) => {}, installers = path.join(app.getPath('userData'), 'installers'), trusted = undefined }) {
    let status = { state: 'idle', version: app.getVersion(), latest: null, required: false, percent: 0, error: '', checkedAt: 0 };
    let downloaded = '';
    // the window gets the first line; the whole error goes to the app's log (scrubbed there: backend/app/log.js)
    const short = (err) => { try { log(err); } catch (_) { /* only a note */ } return String(err?.message || err).split('\n')[0].slice(0, 200); };
    const set = (patch) => {
        status = { ...status, ...patch };
        onChange(status);
    };
    autoUpdater.autoDownload = true;
    // on only once a download passed the signature check (verified below)
    autoUpdater.autoInstallOnAppQuit = false;
    // the site's release for the version being downloaded: { version, file, sha256, signature }
    let offered = null;
    autoUpdater.allowDowngrade = false;
    autoUpdater.logger = null;

    const note = (title, body) => { if (Notification.isSupported()) keepNote(new Notification({ title, body, icon: icon() })).show(); };

    autoUpdater.on('checking-for-update', () => set({ state: 'checking', error: '' }));
    autoUpdater.on('update-not-available', () => set({ state: 'none' }));
    autoUpdater.on('update-available', (info) => set({ state: 'downloading', percent: 0, latest: { ...(status.latest || {}), version: info.version } }));
    autoUpdater.on('download-progress', (p) => set({ state: 'downloading', percent: Math.floor(p.percent || 0) }));
    let installing = false;
    /** quitAndInstall did not happen: the app goes on as before (closing the window hides it again) */
    const notInstalled = () => {
        installing = false;
        started = false;
        autoUpdater.autoInstallOnAppQuit = Boolean(downloaded) && !busy();
        installFailed();
    };
    autoUpdater.on('error', (err) => {
        set({ state: 'error', error: short(err) });
        if (installing) notInstalled();
    });
    autoUpdater.on('update-downloaded', async (info) => {
        const release = offered; // a later check may replace it while the file is being hashed
        const ok = await checkDownload(release, { file: info.downloadedFile, version: info.version, keys: trusted });
        if (!ok.ok) {
            log(new Error(`update ${info.version} refused: ${ok.why}`));
            set({ state: 'error', error: texts().updateUnsafe || 'The update failed its safety check and was not installed.' });
            fs.promises.rm(info.downloadedFile, { force: true }).catch(() => {});
            return;
        }
        downloaded = info.version;
        autoUpdater.autoInstallOnAppQuit = !busy();
        keepInstaller(installers, info.downloadedFile, info.version, release).catch(() => {});
        set({ state: 'ready', percent: 100, latest: { ...(status.latest || {}), version: info.version } });
        if (status.required) {
            note(texts().updateRequired, texts().updateRequiredBody(info.version));
            install();
        } else {
            note(texts().updateReady, texts().updateReadyBody(info.version));
        }
    });
    // A ready update installs by itself once the person is away (the window hidden or minimised) and nothing is busy: the next time
    // they look, the new version is there. While the window is in use it only says so (a banner with "Restart now")
    let autoTried = '';
    setInterval(() => {
        if (!downloaded || autoTried === downloaded || !idle() || busy()) return;
        autoTried = downloaded; // once per version: a failed install is not retried every minute
        install();
    }, 60_000).unref();

    let waitTimer = null;
    // one installer run per process: a second (the quit's autoInstallOnAppQuit, another press) would overlap the first, whose
    // old uninstaller removes the Installed-apps entry the new one writes only at its end
    let started = false;
    function install() {
        if (!downloaded) return false;
        if (started) return true;
        // never while Studio is open or a transfer runs: wait, then install (a required update) or keep it ready
        if (busy()) {
            set({ waiting: true });
            clearTimeout(waitTimer);
            waitTimer = setTimeout(() => { if (status.required) install(); else set({ waiting: busy() }); }, BUSY_WAIT_MS);
            return false;
        }
        set({ waiting: false });
        beforeInstall();
        installing = true;
        started = true;
        autoUpdater.autoInstallOnAppQuit = false;
        setImmediate(() => {
            // silent (no installer pages: a closed or cancelled installer left the old version, and the update came again),
            // and the app started again after it, hidden if it was (hiddenAfterUpdate)
            try { autoUpdater.quitAndInstall(true, true); } catch (err) { set({ state: 'error', error: short(err) }); notInstalled(); }
        });
        return true;
    }

    /** pressed: the person asked (Settings, tray); else an automatic check, only while signed in */
    async function check(pressed = false) {
        const base = site();
        if (!base || (!pressed && !may())) return status;
        set({ state: 'checking', error: '', checkedAt: Date.now() });
        try {
            // what the site says: the newest version and whether this one must update (its minVersion)
            const out = await release(pressed);
            offered = out && out.latest ? { platform: 'windows', version: String(out.latest.version || ''), file: String(out.latest.file || ''), sha256: String(out.latest.sha256 || ''), signature: out.latest.signature } : null;
            // a version the site pulled: the one before it is offered, older than this
            autoUpdater.allowDowngrade = Boolean(out && out.downgrade);
            const latest = out && out.latest ? { version: String(out.latest.version || ''), notes: out.latest.notes || null, size: Number(out.latest.size) || 0 } : null;
            const required = Boolean(out && out.update === 'required' && latest && compareVersions(latest.version, app.getVersion()) > 0);
            if (latest && out.downgrade) latest.downgrade = true;
            set({ latest, required });
            if (required && downloaded) { install(); return status; }
            if (!app.isPackaged) {
                // a development run cannot install: only say what the site has
                set({ state: out && out.update !== 'none' ? 'available' : 'none' });
                return status;
            }
            // nothing newer on the site: no need to ask the feed (it is not there until a first release is published)
            if (out && out.update === 'none' && !downloaded) {
                set({ state: 'none' });
                return status;
            }
        } catch (err) {
            set({ state: 'error', error: short(err) });
            // without the site's answer a download could not be checked: it would be fetched whole and then refused as unsafe
            if (!app.isPackaged || (!offered && !downloaded)) return status;
        }
        if (downloaded) { set({ state: 'ready' }); return status; }
        autoUpdater.setFeedURL({ provider: 'generic', url: `${base}/app/download/windows/` });
        try {
            await autoUpdater.checkForUpdates();
        } catch (err) {
            set({ state: 'error', error: short(err) });
        }
        return status;
    }

    /** The kept installer to go back to, only when a signed release for its version is kept with it */
    function goBackTarget() {
        const prev = previousInstaller(installers, app.getVersion());
        if (!prev) return null;
        const release = keptRelease(prev.file);
        return signatureGood(release, trusted) && String(release.version) === prev.version ? { ...prev, release } : null;
    }
    let goingBack = false;

    return {
        start() {
            setTimeout(() => { check().catch(() => {}); }, 10_000);
            setInterval(() => { check().catch(() => {}); }, EVERY_MS);
        },
        check,
        status: () => ({ ...status, previous: (goBackTarget() || {}).version || null }),
        ready: () => Boolean(downloaded),
        install,
        /** The app is quitting: a ready update installs now only when nothing is busy */
        quitting() { autoUpdater.autoInstallOnAppQuit = Boolean(downloaded) && !started && !busy(); },
        /** Run the previous version's installer (the app quits for it): its version, or null when none is kept */
        async goBack() {
            if (busy()) return { busy: true };
            const prev = goBackTarget();
            if (!prev || goingBack) return null;
            goingBack = true; // a second press during the check must not start a second installer
            try {
                // the file on disk is the signed one, checked again here: it has sat in the user's folder since its download
                const ok = await checkDownload(prev.release, { file: prev.file, version: prev.version, keys: trusted });
                if (!ok.ok) {
                    log(new Error(`going back to ${prev.version} refused: ${ok.why}`));
                    return { unsafe: true };
                }
                if (busy()) return { busy: true };
                const out = await new Promise((resolve) => {
                    let child;
                    // silent as an update (/S), and the app started again after it (--force-run)
                    try { child = spawn(prev.file, GO_BACK_ARGS, { detached: true, stdio: 'ignore' }); } catch (_) { resolve({ failed: true }); return; }
                    // the app quits only once the installer runs: one that cannot start (antivirus, file gone) leaves the app open
                    child.once('error', () => resolve({ failed: true }));
                    child.once('spawn', () => {
                        child.unref();
                        beforeInstall();
                        resolve({ version: prev.version });
                        setImmediate(() => app.quit());
                    });
                });
                if (out.version) started = true;
                return out;
            } finally {
                goingBack = false;
            }
        }
    };
}

module.exports = { createUpdates, GO_BACK_ARGS };
