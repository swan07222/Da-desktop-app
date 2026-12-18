'use strict';

// Updates from the site, not a store: electron-updater reads /app/download/windows/latest.yml (published with the installer
// by the site's backend/scripts/app-release.js), downloads in the background, checks the file's sha512 from latest.yml, and
// installs when the app next quits. An update the site marks required (GET /api/v1/app/release: its minVersion is above this
// version) is installed at once.
// Checked at start and every 4 hours while signed in, and from Settings ("Check for updates"); the window shows where it stands
// (status()). Signed out the app is an offline tasker and makes no request: then only when the person presses the button.
// The feed address follows the site address in the settings.
// Never while Model3D Studio (Blender) is open or a download or upload runs (busy()): a ready update waits, a required one
// is installed as soon as nothing is busy, and quitting while busy does not install it.
// Going back: every installer downloaded is kept in <userData>/installers (the two newest); "Go back to the previous version"
// (goBack) runs the newest one older than this version. The very first version installed has no installer kept: going back
// from it means installing the older version from the site's download page by hand.

const path = require('path');
const { spawn } = require('child_process');
const { app, Notification } = require('electron');
const { autoUpdater } = require('electron-updater');
const { compareVersions } = require('../shared/rules');
const { keepInstaller, previousInstaller } = require('./installers');

const EVERY_MS = 4 * 3600e3;
const BUSY_WAIT_MS = 30_000;
/**
 * site(): the site's address; release(): GET /api/v1/app/release for this version (through the app's API client);
 * texts(), icon(); onChange(status): tell the window and the tray; beforeInstall(): the app is about to quit for it
 */
function createUpdates({ site, release, texts, icon, onChange, beforeInstall, installFailed = () => {}, may = () => true, busy = () => false, idle = () => false, installers = path.join(app.getPath('userData'), 'installers') }) {
    let status = { state: 'idle', version: app.getVersion(), latest: null, required: false, percent: 0, error: '', checkedAt: 0 };
    let downloaded = '';
    const short = (err) => String(err?.message || err).split('\n')[0].slice(0, 200);
    const set = (patch) => {
        status = { ...status, ...patch };
        onChange(status);
    };
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowDowngrade = false;
    autoUpdater.logger = null;

    const note = (title, body) => { if (Notification.isSupported()) new Notification({ title, body, icon: icon() }).show(); };

    autoUpdater.on('checking-for-update', () => set({ state: 'checking', error: '' }));
    autoUpdater.on('update-not-available', () => set({ state: 'none' }));
    autoUpdater.on('update-available', (info) => set({ state: 'downloading', percent: 0, latest: { ...(status.latest || {}), version: info.version } }));
    autoUpdater.on('download-progress', (p) => set({ state: 'downloading', percent: Math.floor(p.percent || 0) }));
    let installing = false;
    autoUpdater.on('error', (err) => {
        set({ state: 'error', error: short(err) });
        // quitAndInstall did not happen: the app goes on as before (closing the window hides it again)
        if (installing) { installing = false; installFailed(); }
    });
    autoUpdater.on('update-downloaded', (info) => {
        downloaded = info.version;
        keepInstaller(installers, info.downloadedFile, info.version);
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
    function install() {
        if (!downloaded) return false;
        if (installing) return true;     // one installer per version: a second run in the middle of the first loses the app's Windows entry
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
        autoUpdater.autoInstallOnAppQuit = false;     // quitAndInstall starts the installer itself: quitting must not start another
        setImmediate(() => {
            // silent (no installer pages), and the app starts again afterwards
            try { autoUpdater.quitAndInstall(true, true); } catch (err) { set({ state: 'error', error: short(err) }); installing = false; installFailed(); }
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
            const latest = out && out.latest ? { version: String(out.latest.version || ''), notes: out.latest.notes || null, size: Number(out.latest.size) || 0 } : null;
            const required = Boolean(out && out.update === 'required' && latest && compareVersions(latest.version, app.getVersion()) > 0);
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
            if (!app.isPackaged) return status;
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

    return {
        start() {
            setTimeout(() => { check().catch(() => {}); }, 10_000);
            setInterval(() => { check().catch(() => {}); }, EVERY_MS);
        },
        check,
        status: () => ({ ...status, previous: (previousInstaller(installers, app.getVersion()) || {}).version || null }),
        ready: () => Boolean(downloaded),
        install,
        /** The app is quitting: a ready update installs now only when nothing is busy */
        quitting() { autoUpdater.autoInstallOnAppQuit = !installing && !busy(); },
        /** Run the previous version's installer (the app quits for it): its version, or null when none is kept */
        goBack() {
            if (busy()) return { busy: true };
            const prev = previousInstaller(installers, app.getVersion());
            if (!prev) return null;
            return new Promise((resolve) => {
                let child;
                try { child = spawn(prev.file, [], { detached: true, stdio: 'ignore' }); } catch (_) { resolve({ failed: true }); return; }
                // the app quits only once the installer runs: one that cannot start (antivirus, file gone) leaves the app open
                child.once('error', () => resolve({ failed: true }));
                child.once('spawn', () => {
                    child.unref();
                    beforeInstall();
                    resolve({ version: prev.version });
                    setImmediate(() => app.quit());
                });
            });
        }
    };
}

module.exports = { createUpdates };
