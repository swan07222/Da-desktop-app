// @ts-check
'use strict';

// Updates from the site, not a store: electron-updater reads /app/download/windows/latest.yml (published with the installer
// by the site's backend/scripts/app-release.js), downloads in the background, checks the file's sha512 from latest.yml, and
// installs when the app next quits, or once the window is hidden and nothing is busy. An update the site marks required (GET /api/v1/app/release: its minVersion is above this
// version) is installed at once.
// Checked at start and every 4 hours while signed in, and from Settings ("Check for updates"); the window shows where it stands
// (status()). Signed out the app is an offline tasker and makes no request: then only when the person presses the button.
// The feed is the build's own site (build/site.json, https in an installed app), never an address set in the app
// (backend/app/settings.js updateSite).
// Never while Ybtianke Studio (Blender, or its own window) is open, in a call, or while a file or a message is on its way
// (busy() says which): a ready update waits and says what for, one that was asked for or is required goes on by itself when
// that is over, and quitting while busy does not install it. Before the app restarts by itself while its window is in use, the
// window counts down (countdown), so half-written words can be sent or copied.
// The app closes for an update only once the installer runs: the file is checked again first (it may have waited for days, and
// a cleaner or an antivirus program may have taken it), and one that cannot start leaves the app open, saying why. After
// two failed starts it is downloaded once more. What happens after the app has closed is seen by nobody: the version being installed
// is noted, and an app that starts as the version before says that it did not go in (missed), offers it again, and never tries it
// by itself a second time: a required one would close the app at every start.
// Signed: a download is installed only when its sha256 matches the site's release and that release carries a good signature
// from the build PC (./signature.js); until then nothing installs, not even on quit. A version the site has pulled
// (downgrade: true) is replaced by the one before it, but only when the person presses "Restart now": that answer is not signed,
// so the site alone never puts an older version on a PC. A download the site no longer offers (pulled, or a newer one is out)
// is not installed. electron-updater's own install at quit is not enough: it looks at autoInstallOnAppQuit the moment the
// download ends, before the checks here are done, so this file listens to the app's quit itself.
// Going back: every installer downloaded is kept in <userData>/installers (the two newest); "Go back to the previous version"
// (goBack) runs the newest one older than this version, after the same signature and sha256 check as a download, against the
// release kept with it. An installer with no signed release kept (the very first one installed, or one kept by an app that
// did not keep releases) is not offered: going back is then by hand, from the site's download page. The version gone back
// from is remembered (declined): it comes again only when it is required or the person presses "Check for updates". A version
// the site took back while this PC had it is remembered too: going back never leads to it.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { app, Notification } = require('electron');
const { autoUpdater } = require('electron-updater');
const { compareVersions } = require('../shared/rules');
const { keepInstaller, previousInstaller, keptRelease, dropInstaller } = require('./installers');
const { keepNote } = require('../app/notes');
const { whyOf, wordsFor } = require('../net/why');
const { checkDownload, signatureGood } = require('./signature');

const EVERY_MS = 4 * 3600e3;
/** While an update waits: how often it is looked whether what it waits for is over */
const LOOK_MS = 5000;
/** The installer as electron-updater starts it: no pages (a closed or cancelled one left the old version), the app started after it */
const UPDATE_ARGS = ['--updated', '/S', '--force-run'];
/** The kept installer of the version before, run the same way (it is not an update: the app that starts shows its window) */
const GO_BACK_ARGS = ['/S', '--force-run'];
/** An installer that is still there after this long has started: one that is blocked ends at once */
const SEEN_MS = 600;
/** Starts of one downloaded file, then it is fetched again */
const MOST_STARTS = 2;
/** A required update whose installer did not start is tried again after this long */
const AGAIN_MS = 60_000;
/** The installer may still be at work this long after the app closed for it: before that nothing is said to have failed */
const INSTALLS_MS = 3 * 60_000;
/** The installer starts the version that is still there with this, when it could not put the new one in (build/installer.nsh) */
const FAILED_ARG = '--update-failed';

/** What went wrong, in both languages: the window, Settings and the tray say the same */
const SAYS = {
    unsafe: {
        zh: '更新没有通过安全检查，未安装。请稍后再试，或联系管理员。',
        en: 'The update failed its safety check and was not installed. Try again later or tell an admin.'
    },
    start: {
        zh: '更新没能开始安装，应用照常可用。请再试一次；还不行，请看看杀毒软件有没有拦住它。',
        en: 'The update could not start installing; the app works as before. Try again; if it still fails, see whether your antivirus program blocked it.'
    },
    again: {
        zh: '更新没能开始安装，正在重新下载。',
        en: 'The update could not start installing. It is being downloaded again.'
    },
    offline: {
        zh: '现在连不上网站，请稍后再检查更新。',
        en: 'The site cannot be reached now. Check for updates again later.'
    }
};

/**
 * Start an installer and see that it runs → '' or what went wrong. The app quits only after this
 * @returns {Promise<string>}
 */
function startInstaller(file, args) {
    return new Promise((resolve) => {
        let timer = null;
        let child;
        try { child = spawn(file, args, { detached: true, stdio: 'ignore' }); } catch (err) { resolve(String(err && err.message || err)); return; }
        const ended = (code) => done(`it ended at once (${code})`);
        const done = (problem) => { clearTimeout(timer); child.off('exit', ended); resolve(problem); };
        child.once('error', (err) => done(String(err && err.message || err)));
        child.once('exit', ended);
        child.once('spawn', () => { timer = setTimeout(() => { child.unref(); done(''); }, SEEN_MS); });
    });
}

/**
 * site(): the site's address; release(): GET /api/v1/app/release for this version (through the app's API client);
 * texts(), icon(); onChange(status): tell the window and the tray; beforeInstall(): the installer runs, the app is about to quit;
 * onFailed(): "Restart now" was pressed and the installer did not start (the status says it): somebody has to see that;
 * busy(): what an update has to wait for ('' for nothing; backend/app/busy.js), look(): asked once more of Windows just before;
 * countdown: ms the window counts down before the app restarts by itself while it is in use; declined: { get(), set(version) }:
 * the version the person went back from; memory: { get(key, or), set(key, value) }, both kept between starts
 */
function createUpdates({ site, release, texts, icon, onChange, beforeInstall, onFailed = () => {}, may = () => true, busy = () => /** @type {any} */ (''), look = async () => /** @type {unknown} */ (null), idle = () => false, log = (_err) => {}, installers = path.join(app.getPath('userData'), 'installers'), trusted = undefined, countdown = 0, declined = { get: () => '', set: (_version) => {} }, memory = { get: (_key, or) => or, set: (_key, _value) => {} } }) {
    /** @type {any} */
    let status = { state: 'idle', version: app.getVersion(), latest: null, required: false, percent: 0, error: '', says: null, checkedAt: 0, waiting: '', restartAt: 0, held: false };
    /** The version whose installer ran before this start and that is not the one running now; missed: that is certain, and is said */
    let missing = '';
    let missed = false;
    let downloaded = '';
    let downloadedSha = '';
    /** The ready installer and the site's signed release it was checked against */
    let ready = { file: '', release: /** @type {any} */ (null) };
    // the window gets the first line; the whole error goes to the app's log (scrubbed there: backend/app/log.js)
    const short = (err) => { try { log(err); } catch (_) { /* only a note */ } return String(err?.message || err).split('\n')[0].slice(0, 200); };
    /** The version to go back to, looked up once and again when the kept installers change @type {string | null | undefined} */
    let before;
    const previous = () => { if (before === undefined) before = (goBackTarget() || {}).version || null; return before; };
    /** What is new in the versions the site told of: { version: { zh, en } } */
    const notesOf = (version) => memory.get('updateNotes', {})[version] || null;
    /** The status as the window gets it, always whole */
    const full = () => ({ ...status, previous: previous(), notes: notesOf(status.version), missed: missed ? missing : '' });
    const set = (patch) => {
        status = { ...status, ...patch };
        onChange(full());
    };
    /** The state after a failed check or download: words that help when the network is what failed */
    const failed = (err) => {
        const why = err && err.why || (/\bnet::ERR_/.test(String(err && err.message)) ? whyOf(err) : '');
        return { state: 'error', error: short(err), says: err && err.zh && err.en ? { zh: err.zh, en: err.en } : why ? wordsFor(why) || SAYS.offline : null };
    };
    autoUpdater.autoDownload = true;
    // on only once a download passed the signature check (verified below)
    autoUpdater.autoInstallOnAppQuit = false;
    // the site's release for the version being downloaded: { version, file, sha256, signature }
    let offered = null;
    autoUpdater.allowDowngrade = false;
    autoUpdater.logger = null;

    const isOlder = (version) => compareVersions(version, app.getVersion()) < 0;
    /** The ready update may install without a click: never an older version, one that did not go in before, nor the one the person went back from */
    const byItself = () => Boolean(downloaded) && !isOlder(downloaded) && downloaded !== missing && (status.required || declined.get() !== downloaded);
    const mayAtQuit = () => byItself() && !started && !skipQuit && !busy();

    const note = (title, body) => { if (Notification.isSupported()) keepNote(new Notification({ title, body, icon: icon() })).show(); };

    const tried = memory.get('installing', null);
    if (tried && tried.from === app.getVersion() && tried.version !== tried.from) {
        missing = String(tried.version);
        const left = process.argv.includes(FAILED_ARG) ? 0 : tried.at + INSTALLS_MS - Date.now();
        const sure = () => {
            if (!missing) return;
            missed = true;
            log(new Error(`the update to ${missing} did not go in`));
            note(texts().updateMissed, texts().updateMissedBody(missing));
            set({});
        };
        // (a clock that was set back does not make it wait for days)
        setTimeout(sure, Math.min(Math.max(left, 3000), INSTALLS_MS)).unref?.();
    }
    if (tried) memory.set('installing', null);
    /** Noted before the app closes for an installer: the app that starts next looks what came of it */
    const leavingFor = (version) => memory.set('installing', { version, from: app.getVersion(), at: Date.now() });
    /** The site offers another version, or none: the one that did not go in is no news any more */
    function forgetMissed() { missing = ''; missed = false; }

    autoUpdater.on('checking-for-update', () => set({ state: 'checking', error: '' }));
    autoUpdater.on('update-not-available', () => set({ state: 'none' }));
    autoUpdater.on('update-available', (info) => set({ state: 'downloading', percent: 0, latest: { ...(status.latest || {}), version: info.version } }));
    autoUpdater.on('download-progress', (p) => set({ state: 'downloading', percent: Math.floor(p.percent || 0) }));
    autoUpdater.on('error', (err) => { set(failed(err)); });
    autoUpdater.on('update-downloaded', async (info) => {
        const release = offered; // a later check may replace it while the file is being hashed
        if (!release) { set({ state: 'none' }); return; } // taken back while it came
        const ok = await checkDownload(release, { file: info.downloadedFile, version: info.version, keys: trusted });
        if (!ok.ok) {
            log(new Error(`update ${info.version} refused: ${ok.why}`));
            // gone before anybody is told and asks again: the next download has the same name
            await fs.promises.rm(info.downloadedFile, { force: true }).catch(() => {});
            set({ state: 'error', error: `refused: ${ok.why}`, says: SAYS.unsafe });
            return;
        }
        if (!offered || offered.version !== info.version || offered.sha256 !== release.sha256) { set({ state: 'none' }); return; }
        downloaded = info.version;
        downloadedSha = release.sha256;
        ready = { file: info.downloadedFile, release };
        starts = 0;
        autoUpdater.autoInstallOnAppQuit = mayAtQuit();
        // (the oldest one kept goes for it: what there is to go back to may change)
        keepInstaller(installers, info.downloadedFile, info.version, release).then(() => { before = undefined; set({}); }, () => {});
        set({ state: 'ready', percent: 100, says: null, latest: { ...(status.latest || {}), version: info.version } });
        // (it did not go in the last time: it waits for a click, and the window says so)
        if (downloaded === missing) return;
        if (status.required) {
            note(texts().updateRequired, texts().updateRequiredBody(info.version));
            wanted = 'required';
            goOn();
        } else {
            note(texts().updateReady, (byItself() ? texts().updateReadyBody : texts().updateReadyAskBody)(info.version));
        }
    });
    // A ready update installs by itself once the person is away (the window hidden or minimised) and nothing is busy: the next time
    // they look, the new version is there. While the window is in use it only says so (a banner with "Restart now")
    let autoTried = '';
    setInterval(() => {
        if (!byItself() || autoTried === downloaded || !idle() || busy() || wanted) return;
        autoTried = downloaded; // once per version: a failed install is not retried every minute
        wanted = 'away';
        goOn();
    }, 60_000).unref();

    /** Who wants the ready update in now: 'person' (Restart now), 'required' (the site), 'away' (nobody looks), '' */
    let wanted = '';
    let timer = null;
    // one installer run per process: a second (the quit's autoInstallOnAppQuit, another press) would overlap the first, whose
    // old uninstaller removes the Installed-apps entry the new one writes only at its end
    let started = false;
    let starts = 0;
    /** The versions fetched once more after their installer did not start: not a third time */
    const fetchedAgain = new Set();
    let skipQuit = false;
    const later = (fn, ms) => { clearTimeout(timer); timer = setTimeout(fn, ms); };

    /** Something is going on: the update says what it waits for, and goes on when that is over */
    function wait(why) {
        // away: nothing was asked for, the next quiet minute will do
        if (wanted === 'away') { wanted = ''; autoTried = ''; return; }
        if (status.waiting !== why || status.restartAt) set({ waiting: why, restartAt: 0 });
        later(goOn, LOOK_MS);
    }
    /** What was asked for or is required, when nothing is busy: at once while nobody looks, else after a countdown */
    function goOn() {
        if (!wanted || !downloaded || started) return;
        const why = busy();
        if (why) { wait(why); return; }
        if (countdown > 0 && !idle()) {
            const late = Date.now() - status.restartAt;
            if (late < 0) return; // counting already
            // not counted yet, or so long ago that the PC slept meanwhile and nobody saw it
            if (late > countdown) { set({ waiting: '', restartAt: Date.now() + countdown }); later(goOn, countdown + 50); return; }
        }
        run();
    }
    /** "Restart now": true when it goes ahead, false when it has to wait (status().waiting says for what) or nothing is ready */
    function install() {
        if (!downloaded) return false;
        if (started) return true;
        if (wanted !== 'required') wanted = 'person';
        const why = busy();
        if (why) { wait(why); return false; }
        run();
        return true;
    }
    /** "Not now": what was asked for is not; a required update still comes */
    function cancel() {
        if (wanted === 'required' || started) return full();
        wanted = '';
        clearTimeout(timer);
        set({ waiting: '', restartAt: 0 });
        return full();
    }

    async function run() {
        started = true;
        clearTimeout(timer);
        autoUpdater.autoInstallOnAppQuit = false;
        set({ waiting: '', restartAt: 0, says: null });
        const { file, release: signed } = ready;
        const version = downloaded;
        await look().catch(() => {});
        const why = busy();
        if (why) { stay(); if (instead) plainly(); else wait(why); return; }
        // the file once more: only what was signed is ever run
        const ok = await checkDownload(signed, { file, version, keys: trusted });
        const problem = ok.ok ? await startInstaller(file, UPDATE_ARGS) : `its file is not the one that was downloaded (${ok.why})`;
        if (!problem) {
            leavingFor(version);
            beforeInstall();
            setImmediate(() => app.quit());
            return;
        }
        log(new Error(`the installer of ${version} did not start: ${problem}`));
        stay();
        starts += 1;
        if (instead) { plainly(); return; }
        if (wanted === 'person') onFailed();
        // (taken back by the site while it was tried)
        if (downloaded !== version) return;
        if (ok.ok && starts < MOST_STARTS) {
            set({ says: SAYS.start });
            if (wanted === 'required') later(goOn, AGAIN_MS); else wanted = '';
            return;
        }
        await fetchAgain(version, file);
    }
    /** The installer does not run: the app goes on as before */
    function stay() {
        started = false;
        autoUpdater.autoInstallOnAppQuit = mayAtQuit();
    }
    /** The installer on disk is no good: the version is downloaded again, once */
    async function fetchAgain(version, file) {
        dropDownload();
        await fs.promises.rm(file, { force: true }).catch(() => {});
        if (fetchedAgain.has(version)) { set({ state: 'error', error: 'the installer did not start', says: SAYS.start }); return; }
        fetchedAgain.add(version);
        set({ state: 'downloading', percent: 0, says: SAYS.again });
        try { await autoUpdater.checkForUpdates(); } catch (err) { set(failed(err)); }
    }

    /**
     * The person lets the app restart after an error inside it (backend/app/crash.js): a ready update goes in on the way, else
     * plain() restarts it, with nothing installed under the app that is starting again
     */
    let instead = null;
    function restart(plain) {
        if (started) return;
        instead = plain;
        if (!byItself() || busy()) plainly(); else run();
    }
    function plainly() {
        const plain = instead;
        instead = null;
        skipQuit = true;
        plain();
    }

    // The app quits: a checked update installs now. One run only: install() set started, and autoInstallOnAppQuit is off then
    app.on('quit', (_event, exitCode) => {
        if (exitCode !== 0 || !downloaded || started || !autoUpdater.autoInstallOnAppQuit) return;
        started = true;
        autoUpdater.autoInstallOnAppQuit = false;
        leavingFor(downloaded);
        // (silent, the app not started again: the person closed it) install() is BaseUpdater's, not in AppUpdater's types
        try { /** @type {any} */ (autoUpdater).install(true, false); } catch (err) { short(err); }
    });

    /** The ready download is not what the site offers now: it is never installed (its file stays in the updater's cache) */
    function dropDownload() {
        downloaded = '';
        downloadedSha = '';
        ready = { file: '', release: null };
        wanted = '';
        autoUpdater.autoInstallOnAppQuit = false;
        clearTimeout(timer);
        set({ waiting: '', restartAt: 0 });
    }

    /** The site took this version back: going back never leads to it again, and its installer goes */
    function withdrawn(version) {
        const known = memory.get('withdrawnUpdates', []);
        if (!known.includes(version)) memory.set('withdrawnUpdates', [...known, version].slice(-20));
        dropInstaller(installers, version).then(() => { before = undefined; }, () => {});
    }
    /** What is new in a version, kept for after the update (this version, the one offered and the one before are enough) */
    function keepNotes(version, notes) {
        const words = notes && { zh: String(notes.zh || ''), en: String(notes.en || '') };
        const kept = memory.get('updateNotes', {});
        if (!words || !(words.zh || words.en) || JSON.stringify(kept[version]) === JSON.stringify(words)) return;
        const all = Object.entries({ ...kept, [version]: words }).filter(([v]) => v === version || v === status.version || v === previous());
        memory.set('updateNotes', Object.fromEntries(all));
    }

    /** pressed: the person asked (Settings, tray); else an automatic check, only while signed in */
    async function check(pressed = false) {
        const base = site();
        if (!base || started || (!pressed && !may())) return full();
        set({ state: 'checking', error: '', says: null, held: false, checkedAt: Date.now() });
        try {
            // what the site says: the newest version and whether this one must update (its minVersion)
            const out = await release(pressed);
            offered = out && out.latest && out.update !== 'none' ? { platform: 'windows', version: String(out.latest.version || ''), file: String(out.latest.file || ''), sha256: String(out.latest.sha256 || ''), signature: out.latest.signature } : null;
            // a version the site pulled: the one before it is offered, older than this
            autoUpdater.allowDowngrade = Boolean(out && out.downgrade);
            const latest = out && out.latest ? { version: String(out.latest.version || ''), notes: out.latest.notes || null, size: Number(out.latest.size) || 0 } : null;
            const required = Boolean(out && out.update === 'required' && latest && compareVersions(latest.version, app.getVersion()) > 0);
            if (latest && out.downgrade) { latest.downgrade = true; withdrawn(status.version); }
            if (latest) keepNotes(latest.version, latest.notes);
            // given out step by step: there is a newer version, and this PC's turn has not come
            const held = Boolean(out && out.update === 'none' && latest && compareVersions(latest.version, status.version) > 0);
            set({ latest, required, held });
            // no answer at all is not a "no": a good download stays
            if (out && downloaded && (!offered || offered.version !== downloaded || offered.sha256 !== downloadedSha)) dropDownload();
            if (out && missing && (!offered || offered.version !== missing)) forgetMissed();
            const refused = Boolean(offered && !required && declined.get() && offered.version === declined.get());
            if (refused && pressed) declined.set('');
            if (required && downloaded && downloaded !== missing) { set({ state: 'ready' }); wanted = 'required'; goOn(); return full(); }
            if (!app.isPackaged) {
                // a development run cannot install: only say what the site has
                set({ state: out && out.update !== 'none' ? 'available' : 'none' });
                return full();
            }
            // the version the person went back from: only said, until they ask for it
            if (refused && !pressed) {
                set({ state: 'available', latest: { ...latest, declined: true } });
                return full();
            }
            // nothing newer on the site: no need to ask the feed (it is not there until a first release is published)
            if (out && out.update === 'none' && !downloaded) {
                set({ state: 'none' });
                return full();
            }
        } catch (err) {
            set(failed(err));
            // without the site's answer a download could not be checked: it would be fetched whole and then refused as unsafe
            if (!app.isPackaged || (!offered && !downloaded)) return full();
        }
        if (downloaded) { set({ state: 'ready' }); return full(); }
        autoUpdater.setFeedURL({ provider: 'generic', url: `${base}/app/download/windows/` });
        try {
            await autoUpdater.checkForUpdates();
        } catch (err) {
            set(failed(err));
        }
        return full();
    }

    /** The kept installer to go back to, only when a signed release for its version is kept with it; never a version the site took back */
    function goBackTarget() {
        const prev = previousInstaller(installers, app.getVersion(), memory.get('withdrawnUpdates', []));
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
        status: full,
        ready: () => Boolean(downloaded),
        install, cancel, restart,
        /** The app is quitting: a ready update installs now only when nothing is busy */
        quitting() { autoUpdater.autoInstallOnAppQuit = mayAtQuit(); },
        /** Run the previous version's installer (the app quits for it): its version, or null when none is kept; { busy } says what to end first */
        async goBack() {
            if (busy()) return { busy: busy() };
            const prev = goBackTarget();
            if (!prev || goingBack || started) return null;
            goingBack = true; // a second press during the check must not start a second installer
            try {
                await look().catch(() => {});
                // the file on disk is the signed one, checked again here: it has sat in the user's folder since its download
                const ok = await checkDownload(prev.release, { file: prev.file, version: prev.version, keys: trusted });
                if (!ok.ok) {
                    log(new Error(`going back to ${prev.version} refused: ${ok.why}`));
                    return { unsafe: true };
                }
                if (busy()) return { busy: busy() };
                // kept before the installer runs: the app that starts after it must know
                const declinedBefore = declined.get();
                declined.set(app.getVersion());
                const problem = await startInstaller(prev.file, GO_BACK_ARGS);
                if (problem) {
                    log(new Error(`the installer of ${prev.version} did not start: ${problem}`));
                    declined.set(declinedBefore);
                    return { failed: true };
                }
                started = true;
                beforeInstall();
                setImmediate(() => app.quit());
                return { version: prev.version };
            } finally {
                goingBack = false;
            }
        }
    };
}

module.exports = { createUpdates, GO_BACK_ARGS, UPDATE_ARGS };
