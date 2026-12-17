'use strict';

// Model3D desktop app: its own window and screens (src/renderer, React), connected to the website through its API only.
// No web page of the site is shown and nothing runs a local server: this main process makes every network call
// (src/main/api.js, live.js, files.js) and the window asks for what it needs through a small bridge (src/preload.js →
// handlers below). What a browser tab cannot do is here too: the tray (closing keeps it running, so messages still come),
// native notifications, the unread count on the taskbar, downloads and uploads that resume, and updates from the site.
// One app with Model3D Studio inside (MERGE.md): signed out it is the offline tasker (the Studio home, no network at all);
// signed in it is also chat, calls and meetings, shots to and from Studio, and the live task situation (src/main/nowshare.js).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { app, BrowserWindow, Tray, Menu, Notification, shell, ipcMain, nativeImage, dialog, protocol, safeStorage, session, desktopCapturer, powerSaveBlocker } = require('electron');
const { createSettings, builtInSite, cleanSite } = require('../settings');
const { badgeText, externalUrl, validId, sitePath, compareVersions } = require('../rules');
const { createUpdates } = require('../updates');
const textsFor = require('../texts');
const { createApi, ApiError, errorOf, bodyOf, redirectPath } = require('./api');
const { createSessionStore } = require('./session-store');
const { createLive } = require('./live');
const { download, uploadResult, finishVerdict, Stopped, PieceError, safeName, fileSha256 } = require('./files');
const { CHANNELS } = require('./channels');
const { createStudio, NAME_RE } = require('./studio');
const { createNowShare } = require('./nowshare');
const { createReview } = require('./review');
const { createTransfers } = require('./transfers');
const { hintOf } = require('./hints');
const { createTeamNow } = require('./teamnow');
const { createChatCache, sortConversations } = require('./chatcache');
const { chatDataForm, CHAT_FILE_MAX } = require('./chatform');
const { reviewList } = require('./reviewlist');
const { createReporter, scrub } = require('./reporter');

const APP_DIR = path.join(__dirname, '..', '..');
const UI_DIR = path.join(__dirname, '..', 'renderer', 'dist');
const UNREAD_MS = 60_000;
const IMAGE_MAX = 8 * 1024 * 1024;
// connect-src: for calls only (LiveKit's media server, wss:/https:); onBeforeRequest below lets through only the server a
// call's join answer named, so the window still reaches nothing else
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src wss: https:; media-src 'self' blob: mediastream:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const TABS = { todo: '', fix: '/fix', review: '/review', approved: '/approved', final: '/final' };

// The window's pages come from app://m3d/ (the built files in src/renderer/dist), never from the network
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: false, stream: true } }]);

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    let win = null;
    let tray = null;
    let quitting = false;
    let told = false;
    let unread = 0;
    let lastUnread = 0;
    let online = true;
    let updates = null;
    const settings = createSettings(app.getPath('userData'), builtInSite(APP_DIR));
    const lang = () => (settings.get('lang', 'zh') === 'en' ? 'en' : 'zh');
    const T = () => textsFor(lang());
    const icon = () => nativeImage.createFromPath(path.join(APP_DIR, 'build', 'icon.png'));
    const notifyOn = () => settings.get('notify', true) !== false;
    const send = (channel, data) => { if (win && !win.isDestroyed()) win.webContents.send('m3d:event', channel, data); };

    // Model3D Studio: Documents\Model3D Studio (MODEL3D_DOCUMENTS stands in for Documents, for tests), set up from the copy
    // the installer carries (resources/studio/app; a development run uses studio/dist, or MODEL3D_STUDIO_APP)
    const studioRoot = path.join(process.env.MODEL3D_DOCUMENTS || app.getPath('documents'), 'Model3D Studio');
    const studioSource = process.env.MODEL3D_STUDIO_APP
        || (app.isPackaged ? path.join(process.resourcesPath, 'studio', 'app') : path.join(APP_DIR, 'studio', 'dist', 'Model3D-Offline-Studio', 'app'));
    let studioError = null;
    const studio = createStudio({
        root: studioRoot,
        source: fs.existsSync(path.join(studioSource, 'version.json')) ? studioSource : '',
        onChange: () => send('studio', { changed: true }),
        onExit: () => lookAtStudio(),
        keep: {
            get: (k, d) => settings.get(k, d),
            set: (k, v) => settings.set(k, v),
            /** a Studio started by an app that has quit since: still there when its id is a running blender.exe */
            isBlender: (pid) => {
                try {
                    return /blender\.exe/i.test(execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 5000 }));
                } catch (_) { return false; }
            }
        }
    });

    const store = createSessionStore(app.getPath('userData'), safeStorage);
    const api = createApi({
        site: () => settings.site(), version: app.getVersion(), lang, store,
        os: process.platform === 'win32' ? 'Windows' : process.platform,
        onSignedOut: () => signedOut()
    });
    const review = createReview({ api, studio: { ...studio, open: (pkg) => openShot(pkg) }, root: studioRoot, download, lang });
    const chatCache = createChatCache(app.getPath('userData'), safeStorage);
    const teamNow = createTeamNow({ get: () => api.get('/api/v1/app/now'), onChange: (v) => send('team-now', v) });
    const reporter = createReporter({
        on: () => settings.get('reportErrors', false) === true, signedIn: () => activeAccountSafe(),
        post: (body) => api.post('/api/v1/app/errors', body, { timeoutMs: 15_000 }),
        version: app.getVersion(), os: process.platform === 'win32' ? 'Windows' : process.platform, home: app.getPath('home')
    });
    const activeAccountSafe = () => { try { return activeAccount(); } catch (_) { return false; } };
    process.on('uncaughtException', (err) => { reporter.report('main', err).catch(() => {}); });
    process.on('unhandledRejection', (err) => { reporter.report('main', err).catch(() => {}); });
    const live = createLive({
        site: () => settings.site(), api,
        onEvent: (event, data) => liveEvent(event, data),
        onState: (up) => { send('live-state', up); if (up) setOnline(true); }
    });

    // ---------- The live task situation (now.json → POST /api/v1/app/now, only while signed in) ----------
    const activeAccount = () => { const a = api.account(); return Boolean(a && a.status === 'active' && api.signedIn()); };
    let nowValue = null;
    const nowShare = createNowShare({
        post: (body) => api.post('/api/v1/app/now', body, { timeoutMs: 15_000 }),
        siteOf: (pkg) => studio.siteOf(pkg),
        signedIn: activeAccount,
        onSent: () => sendNow()
    });
    const nowState = () => ({ now: nowValue, open: studio.running(), signedIn: activeAccount(), shared: nowShare.shared() });
    const sendNow = () => send('studio-now', nowState());
    let studioWasOpen = false;
    /** Studio started or closed (its process ended, or an earlier one is gone): { studioOpen } follows */
    function lookAtStudio() {
        const open = studio.running();
        if (open === studioWasOpen) return;
        studioWasOpen = open;
        nowShare.studio(open);
        sendNow();
        send('studio', { running: open, changed: true });
        if (tray) tray.setContextMenu(trayMenu());
        if (!open) studioClosed();
    }

    /**
     * Blender closed: the app comes to the front on the shot that was open, with what to do next ('open' { screen, taskId,
     * package, next: 'upload' | 'fix' | 'check' | 'open' | 'done' })
     */
    let lastPackage = '';
    function studioClosed() {
        const pkg = lastPackage;
        lastPackage = '';
        if (!pkg) return;
        const shot = studio.list().shots.find((x) => x.package === pkg) || null;
        const site = shot && shot.site;
        const next = !shot ? 'open' : shot.handedIn ? 'done' : shot.status === 'ready' ? 'upload' : shot.status === 'problems' ? 'fix' : shot.status === 'working' ? 'check' : 'open';
        show();
        send('open', { screen: site && activeAccount() ? 'tasks' : 'studio', taskId: site ? site.taskId : '', package: pkg, next });
    }

    /**
     * Open Studio on a shot. Blender already open on another shot: { askSwitch: true, current } (the window asks "Switch to
     * this shot?" and asks again with { switch: true }); never a second Blender. While it starts: 'studio-opening'
     * { package, state: 'starting' | 'ready' | 'slow' | 'failed' } until Blender's window is there (or Studio took the shot)
     */
    async function openShot(pkg, o = {}) {
        const target = String(pkg || '');
        const now = studio.running() ? studio.readNow() : null;
        const current = (now && now.package) || '';
        const wanted = target.includes('/') ? target.split('/').pop() : target;
        if (current && wanted && wanted !== 'practice' && current !== wanted && !(o && o.switch)) return { askSwitch: true, current, started: false };
        send('studio-opening', { package: target, state: 'starting' });
        let out;
        try {
            out = await studio.open(target, o && o.problem === true ? { problem: true } : null);
        } catch (err) {
            send('studio-opening', { package: target, state: 'failed', ...(err.zh ? { zh: err.zh, en: err.en } : {}) });
            throw err;
        }
        lookAtStudio();
        watchOpening(target, out);
        return out;
    }
    let openingTimer = null;
    function watchOpening(target, out) {
        clearInterval(openingTimer);
        const since = Date.now();
        const openFile = path.join(studio.settings, 'open.json');
        openingTimer = setInterval(() => {
            let ready = false;
            if (out && out.started && out.pid) {
                if (!studio.running()) { clearInterval(openingTimer); send('studio-opening', { package: target, state: 'failed' }); return; }
                try {
                    // the window title is "N/A" until Blender's window is there
                    const line = execFileSync('tasklist', ['/V', '/FI', `PID eq ${out.pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
                    const cells = line.trim().split('","');
                    ready = cells.length > 8 && !/^N\/A"?$/i.test(cells[cells.length - 1].replace(/"$/, ''));
                } catch (_) { ready = false; }
            } else {
                // Blender was open already: ready once Studio took the shot (it removes open.json)
                ready = !target || !fs.existsSync(openFile);
            }
            if (ready) { clearInterval(openingTimer); send('studio-opening', { package: target, state: 'ready' }); return; }
            if (Date.now() - since > 180_000) { clearInterval(openingTimer); send('studio-opening', { package: target, state: 'slow' }); }
        }, 1500);
    }

    /**
     * The site could not be reached while signed in: the window shows one quiet banner ('net' { online: false }) and works on
     * from what it has (Studio, the chats kept here); the app looks again every 30 s (then every 2 min), and says when it is
     * back. Signed out nothing is looked for (no network at all)
     */
    let netTimer = null;
    let netTries = 0;
    function setOnline(v) {
        if (online === v) return;
        online = v;
        send('net', { online: v });
        if (tray) tray.setContextMenu(trayMenu());
        clearTimeout(netTimer);
        netTries = 0;
        if (!v) lookForSite();
    }
    function lookForSite() {
        clearTimeout(netTimer);
        netTimer = setTimeout(async () => {
            if (online || !api.signedIn()) return;
            netTries++;
            try { await api.get('/api/v1/auth/me', { timeoutMs: 10_000 }); setOnline(true); live.poke(); } catch (e) { if (e && e.status !== 0) setOnline(true); else lookForSite(); }
        }, netTries < 4 ? 30_000 : 120_000);
        if (netTimer.unref) netTimer.unref();
    }

    /** The account now: active ones get the live connection, the unread count and notifications */
    function accountChanged(account) {
        if (account && account.status === 'active') {
            live.start();
            checkUnread();
            nowShare.reset();
            sendNow();
            resumePending();
        } else {
            live.stop();
            setUnread(0);
        }
    }

    function signedOut() {
        live.stop();
        nowShare.stop();
        chatCache.clear();
        teamNow.clear();
        viewing = { screen: '', id: '' };
        setUnread(0);
        sendNow();
        send('signed-out', {});
    }

    // ---------- Live hints → the window, the unread count, notifications ----------
    let unreadTimer = null;
    let noticeTimer = null;
    function liveEvent(event, data) {
        send('live', { event, data });
        if (event === 'now') teamNow.event(data);
        // someone @mentioned this person: 'chat-mention' { id, seq, from } (the window marks the conversation); the taskbar
        // flashes when the person is not reading that chat
        if (event === 'chat.mention' && validId(String(data.id || ''))) {
            const seq = Number(data.seq);
            send('chat-mention', { id: String(data.id), seq: Number.isSafeInteger(seq) ? seq : 0, from: validId(String(data.from || '')) ? String(data.from) : '', fromName: str(data.fromName || data.name || '', 60) });
            if (win && !win.isDestroyed() && !lookingAt('chats', String(data.id))) win.flashFrame(true);
        }
        if (event === 'chat' && data.typing === undefined) {
            clearTimeout(unreadTimer);
            unreadTimer = setTimeout(() => checkUnread({ tell: data.id }), 400);
            if (validId(String(data.id || ''))) chatChanged(String(data.id)).catch(() => {});
        }
        if (event === 'open') checkUnread();
        if (event === 'notice' && !data.read && !data.change) {
            clearTimeout(noticeTimer);
            noticeTimer = setTimeout(() => tellNotice(), 600);
        }
    }

    /** Unread chat messages (/chat/api/unread) on the taskbar and the tray; a notification for a new one when not looking */
    async function checkUnread({ tell = '' } = {}) {
        const a = api.account();
        if (!a || a.status !== 'active') return;
        let n;
        try {
            n = Number((await api.get('/chat/api/unread')).total) || 0;
        } catch (_) {
            return;
        }
        const grew = n > lastUnread;
        lastUnread = n;
        setUnread(n);
        if (tell && grew && notifyOn() && !lookingAt('chats', tell)) tellMessage(tell).catch(() => {});
    }

    /** What the window shows now (app.setLast): no notification for the chat the person is reading */
    let viewing = { screen: '', id: '' };
    const looking = () => Boolean(win && !win.isDestroyed() && win.isVisible() && win.isFocused() && !win.isMinimized());
    const lookingAt = (screen, id) => looking() && viewing.screen === screen && (!id || viewing.id === id);

    /**
     * A chat changed (live { event: 'chat', data: { id } }): the list again (pinned first, then the newest), and the new
     * messages of that conversation, at once, so the window never waits for its own fetch: 'chat-list' { conversations }
     * and 'chat-messages' { id, messages } (after the newest one the app has; the whole newest page when it has none)
     */
    let chatBusy = null;
    async function chatChanged(id) {
        const a = api.account();
        if (!a || a.status !== 'active') return;
        if (!chatBusy) {
            chatBusy = api.get('/chat/api/conversations').then((out) => {
                chatCache.putList(a.id, out);
                send('chat-list', { conversations: sortConversations(out.conversations || [], pins()) });
            }).finally(() => { chatBusy = null; });
        }
        const have = chatCache.messages(a.id, id);
        const after = have.length ? Number(have[have.length - 1].seq) || 0 : 0;
        const out = await api.get(`/chat/api/c/${encodeURIComponent(id)}/messages${after ? `?after=${after}` : ''}`);
        chatCache.putMessages(a.id, id, out);
        send('chat-messages', { id, messages: Array.isArray(out.messages) ? out.messages : [], after });
        await chatBusy;
    }
    const pins = () => { const a = api.account(); const v = a ? settings.get(`pins:${a.id}`, []) : []; return Array.isArray(v) ? v.filter((x) => validId(String(x))).slice(0, 50) : []; };

    async function tellMessage(id) {
        const list = (await api.get('/chat/api/conversations')).conversations || [];
        const c = list.find((x) => x.id === id);
        if (!c || !c.unread || !Notification.isSupported()) return;
        const last = c.last || {};
        const text = last.text || (last.file ? `[${T().file}] ${typeof last.file === 'string' ? last.file : last.file.name || ''}` : T().newMessage);
        const n = new Notification({ title: c.title || T().newMessage, body: `${last.fromName && c.type === 'project' ? `${last.fromName}: ` : ''}${text}`.slice(0, 200), icon: icon() });
        n.on('click', () => { show(); send('open', { screen: 'chats', id }); });
        n.show();
    }

    async function tellNotice() {
        if (!notifyOn() || (win && win.isVisible() && win.isFocused()) || !Notification.isSupported()) return;
        try {
            const out = await api.get('/notices/api?limit=1');
            const item = (out.items || [])[0];
            if (!item || item.read) return;
            const n = new Notification({ title: T().newNotice, body: [item.text, item.projectTitle].filter(Boolean).join(' · ').slice(0, 200), icon: icon() });
            n.on('click', () => { show(); send('open', { screen: 'notices' }); });
            n.show();
        } catch (_) { /* the window shows it anyway */ }
    }

    function setUnread(n) {
        unread = n;
        send('unread', { total: n });
        if (!win || win.isDestroyed()) return;
        const text = badgeText(n);
        if (process.platform === 'win32') {
            win.setOverlayIcon(n ? badgeImage(text) : null, n ? T().unread(n) : '');
            if (n && !win.isFocused()) win.flashFrame(true);
        } else {
            app.setBadgeCount(n);
        }
        if (tray) { tray.setToolTip(n ? `Model3D · ${T().unread(n)}` : 'Model3D'); tray.setContextMenu(trayMenu()); }
    }

    /** A small red circle with the count, for the taskbar */
    function badgeImage(text) {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="15" fill="#e5484d"/><text x="16" y="21" font-family="Segoe UI,Arial" font-size="${text.length > 2 ? 12 : 16}" font-weight="700" fill="#fff" text-anchor="middle">${text}</text></svg>`;
        return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
    }

    // ---------- Transfers (downloads and uploads): at most two at once, speed and time left, the PC kept awake ----------
    let awake = -1;
    const transferList = createTransfers({
        send: (info) => { send('transfer', info); taskbarProgress(); },
        onBusy: (busy) => {
            if (busy && awake < 0) awake = powerSaveBlocker.start('prevent-app-suspension');
            if (!busy && awake >= 0) { powerSaveBlocker.stop(awake); awake = -1; }
            if (tray) tray.setContextMenu(trayMenu());
        }
    });
    const transfers = { values: () => transferList.values() };
    /**
     * A transfer (see transfers.js); its work runs once it has its turn, and frees it when it ends. again(): starts it afresh
     * the same way (for "Retry" on a failed one; kept in memory here, never sent to the window)
     */
    function transferStart(kind, name, extra = {}, again = null) {
        return transferList.start(kind, name, extra, { again });
    }
    function taskbarProgress() {
        if (!win || win.isDestroyed()) return;
        const running = transferList.list().filter((i) => i.state === 'running' || i.state === 'retry');
        if (!running.length) return win.setProgressBar(-1);
        const total = running.reduce((n, i) => n + (i.total || 0), 0);
        const got = running.reduce((n, i) => n + (i.received || 0), 0);
        win.setProgressBar(total ? Math.min(1, got / total) : 2);
    }
    /** A failed transfer: what went wrong, and what to do (one note at the end; the retries before it are quiet) */
    const failed = (err) => ({ text: errorText(err), hint: hintOf(err), status: err && err.status || 0 });
    function transferNote(ok, title, body, file) {
        if (!Notification.isSupported() || !notifyOn()) return;
        const n = new Notification({ title, body, icon: icon() });
        n.on('click', () => { if (ok && file) shell.showItemInFolder(file); else show(); });
        n.show();
    }

    /** Where downloads go: the folder chosen before, or ask (ask: always ask) */
    async function downloadDir(ask) {
        const kept = settings.get('downloadDir', '');
        if (!ask && kept && fs.existsSync(kept)) return kept;
        const r = await dialog.showOpenDialog(win, { title: T().chooseFolder, defaultPath: kept || app.getPath('downloads'), properties: ['openDirectory', 'createDirectory'] });
        if (r.canceled || !r.filePaths[0]) return '';
        settings.set('downloadDir', r.filePaths[0]);
        return r.filePaths[0];
    }

    /**
     * Download one file into a folder as a transfer; returns its id at once (progress comes as 'transfer' events). It waits for
     * its turn (two at once), and is kept in the settings until it ends, so one cut off by quitting carries on from its part
     * file at the next sign-in (resumePending)
     */
    async function startDownload({ urlPath, name, fallbackName, ask, meta = {}, dir: given = '' }) {
        const dir = given || await downloadDir(ask);
        if (!dir) return { cancelled: true };
        return runDownload({ urlPath, dir, name, fallbackName, meta });
    }
    function runDownload({ urlPath, dir, name, fallbackName, meta = {}, key = crypto.randomBytes(6).toString('hex') }) {
        // tried again: the same address into the same folder (a new key, so it is remembered for the next sign-in again)
        const again = () => runDownload({ urlPath, dir, name, fallbackName, meta });
        const t = transferStart('down', name || fallbackName || 'download', { ...meta, pendingKey: key }, again);
        rememberPending(key, { urlPath, dir, name, fallbackName, meta });
        t.turn().then(() => download(api, {
            path: urlPath, dir, name, fallbackName, signal: t.signal,
            // the site's name for it: kept, so after a restart the part file is found again
            onName: (n) => { if (!name) rememberPending(key, { urlPath, dir, name: n, fallbackName, meta }); t.update({ name: n }); },
            onProgress: (received, total) => t.update({ received, total, pct: total ? Math.min(99, Math.floor((received / total) * 100)) : 0, state: 'running', text: '' }),
            onRetry: (seconds) => t.update({ state: 'retry', text: String(seconds), resumes: true })
        })).then((file) => {
            forgetPending(key);
            t.update({ state: 'done', pct: 100, path: file, name: path.basename(file) });
            transferNote(true, T().downloaded, path.basename(file), file);
        }, (err) => {
            const stopped = err instanceof Stopped || (err && err.stopped);
            // stopped by the person: forgotten; cut off by quitting or by the network: tried again at the next sign-in
            if (stopped || !(err instanceof ApiError && err.status === 0)) forgetPending(key);
            t.update({ state: stopped ? 'stopped' : 'failed', ...(stopped ? { text: '' } : failed(err)) });
            if (!stopped) transferNote(false, T().downloadFailed, `${t.info.name}: ${errorText(err)}`);
        }).finally(() => t.done());
        return { id: t.id };
    }
    function rememberPending(key, v) {
        const all = settings.get('pendingDownloads', {});
        all[key] = { ...v, at: Date.now() };
        settings.set('pendingDownloads', all);
    }
    function forgetPending(key) {
        const all = settings.get('pendingDownloads', {});
        if (!all[key]) return;
        delete all[key];
        settings.set('pendingDownloads', all);
    }
    /** Downloads cut off last time (quit, crash, the network): on again from their part files, at most a week old */
    function resumePending() {
        const all = settings.get('pendingDownloads', {});
        for (const [key, v] of Object.entries(all)) {
            const ok = v && typeof v === 'object' && sitePath('file', String(v.urlPath || '')) && typeof v.dir === 'string' && fs.existsSync(v.dir)
                && Date.now() - Number(v.at || 0) < 7 * 86400e3 && ![...transferList.values()].some((t) => t.info.pendingKey === key);
            if (!ok) { forgetPending(key); continue; }
            runDownload({ urlPath: v.urlPath, dir: v.dir, name: v.name ? safeName(String(v.name), 'download') : '', fallbackName: safeName(String(v.fallbackName || ''), 'download'), meta: { ...(v.meta || {}), resumed: true }, key });
        }
    }

    /**
     * Upload a finished ZIP in pieces as a transfer; after(): once the site took it; again(): the whole way it was started,
     * its checks included (see uploadPicked, uploadFromStudio), for "Retry"
     */
    function startUpload(group, taskId, file, after = async () => {}, fields = {}, again = null) {
        const busy = [...transfers.values()].some((t) => t.info.taskId === taskId && t.info.kind === 'up' && ['queued', 'running', 'retry'].includes(t.info.state));
        need(!busy, 'already uploading');
        const t = transferStart('up', path.basename(file), { taskId, ...(fields.unchecked ? { unchecked: true } : {}) }, again);
        t.turn().then(() => uploadResult(api, {
            org: group, taskId, file, signal: t.signal, fields,
            on: {
                start: (received, total) => t.update({ received, total, resumed: received > 0, pct: total ? Math.min(99, Math.floor((received / total) * 100)) : 0 }),
                progress: (received, total) => t.update({ received, total, state: 'running', text: '', pct: total ? Math.min(99, Math.floor((received / total) * 100)) : 99 }),
                retry: (seconds) => t.update({ state: 'retry', text: String(seconds) }),
                back: () => t.update({ state: 'running', text: '' })
            }
        })).then(async (end) => {
            const v = finishVerdict(end);
            t.update({ state: v.good ? 'done' : 'failed', pct: 100, result: { ...end, ...v }, text: v.waiting ? '' : end.text });
            transferNote(v.good, v.good ? T().uploaded : T().uploadFailed, t.info.name);
            if (v.good) await after();
        }, (err) => {
            const stopped = err instanceof Stopped || (err && err.stopped);
            const status = err instanceof PieceError || err instanceof ApiError ? err.status : 0;
            t.update({ state: stopped ? 'stopped' : 'failed', status, text: stopped ? '' : err.said || (err instanceof ApiError && err.status ? err.message : ''), ...(stopped ? {} : { hint: hintOf(err) }) });
            if (!stopped) transferNote(false, T().uploadFailed, t.info.name);
        }).finally(() => t.done());
        return { id: t.id };
    }

    const errorText = (err) => (err && (err.said || err.message)) || 'error';

    async function pickFile({ zip = false } = {}) {
        const r = await dialog.showOpenDialog(win, {
            title: zip ? T().chooseZip : T().chooseFile, properties: ['openFile'],
            filters: zip ? [{ name: T().zip, extensions: ['zip'] }] : [{ name: T().allFiles, extensions: ['*'] }]
        });
        return r.canceled || !r.filePaths[0] ? '' : r.filePaths[0];
    }

    async function fileForm(fields, field, file) {
        const form = new FormData();
        for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null && v !== '') form.append(k, String(v));
        const blob = await fs.openAsBlob(file);
        form.append(field, blob, path.basename(file));
        return form;
    }

    // ---------- What the window may ask (src/preload.js lists the same channels) ----------
    const need = (ok, what = 'bad request') => { if (!ok) throw new ApiError(400, 'bad-request', what); };
    /** A day (YYYY-MM-DD) */
    const DAY_RE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
    const str = (v, max = 4000) => (typeof v === 'string' ? v.slice(0, max) : '');
    /**
     * Ask the site whether a shot may be downloaded (it answers why not). Its "the source clip is missing" (404, gone: false)
     * is not the last word: a shot with only the client's pack still downloads, and the download itself says when it cannot
     */
    async function mayDownload(base) {
        try {
            await api.get(`${base}/can-download.json`);
        } catch (e) {
            if (!(e instanceof ApiError && e.status === 404 && e.data && e.data.gone === false)) throw e;
        }
    }
    /** words for an ApiError the window shows as they are */
    const said = (status, code, zh, en) => Object.assign(new ApiError(status, code, en), { zh, en });
    /**
     * Before an upload: is the task still this person's? A task given to someone else while it was open in Studio keeps
     * its work in Studio, but is not uploaded. (A shot already uploaded has no row: the site then decides.)
     */
    async function mayUpload(group, taskId) {
        let row = null;
        try { row = await api.get(`/${encodeURIComponent(group)}/work/tasks/${encodeURIComponent(taskId)}/row`); } catch (_) { row = null; }
        if (row && typeof row.claim === 'string' && row.claim && row.claim !== 'mine') {
            throw said(409, 'not-yours', `这个任务已经分给了${row.claimName ? ` ${String(row.claimName).slice(0, 60)} ` : '别人'}，不能再上传。你的工作保留在 Studio 里。`,
                `This task now belongs to ${row.claimName ? String(row.claimName).slice(0, 60) : 'someone else'}, so it cannot be uploaded. Your work stays in Studio.`);
        }
        return row;
    }
    /** Is this ZIP one Studio's check passed (the finished ZIP of a shot whose last check passed)? */
    function passedZip(file) {
        return Boolean(studio.packageOfZip(file));
    }
    /** The shot a picked ZIP is (its finished ZIP, else a shot named like it): for the Studio check sent with the upload */
    function packageOfFile(file) {
        const stem = path.basename(file).replace(/\.zip$/i, '').replace(/-repair$/i, '').replace(/ \(\d+\)$/, '');
        return studio.packageOfZip(file) || (NAME_RE.test(stem) && studio.list().shots.some((x) => x.package === stem) ? stem : '');
    }
    const uncheckedFiles = new Map(); // token → file, for "upload it unchecked anyway"
    /** A retry (upload, download into Studio) in the same work group only (signed in to another one since: the task is not there) */
    function sameGroup(group) {
        if (org() !== group) throw said(409, 'other-group', '你已经换了工作组，这个传输不能再重试。', 'You are in another work group now, so this transfer cannot be tried again.');
    }
    /**
     * Upload a picked ZIP for a task, after its checks: not another task's shot, still this person's task, and (unless the
     * tasker said "upload it unchecked") passed in Studio. Retry runs this again, checks and all
     */
    async function uploadPicked(group, taskId, file, { unchecked = false } = {}) {
        sameGroup(group);
        otherTask(packageOfFile(file), taskId);
        if (!unchecked && !passedZip(file)) {
            throw said(409, 'unchecked', '这个 ZIP 已经不是通过 Studio 检查的那个了，请在任务里重新上传。', 'This ZIP is no longer the one that passed the check in Studio: upload it again from the task.');
        }
        await mayUpload(group, taskId);
        return startUpload(group, taskId, file, undefined, { ...studio.checkFields(packageOfFile(file)), ...(unchecked ? { unchecked: true } : {}) },
            () => uploadPicked(group, taskId, file, { unchecked }));
    }
    /** Upload a shot's passed ZIP from Studio's finished folder, after the same checks; then Studio's upload mark. Retry runs this again */
    async function uploadFromStudio(group, taskId, pkg) {
        sameGroup(group);
        otherTask(pkg, taskId);
        const file = studio.finishedZip(pkg);
        if (!file) throw said(409, 'no-zip', '这个镜头在 Studio 里还没有通过检查的 ZIP，请先在 Studio 里检查。', 'This shot has no passed ZIP in Studio yet: check it in Studio first.');
        await mayUpload(group, taskId);
        return startUpload(group, taskId, file, async () => {
            try { await studio.helper('mark', pkg, 'website'); } catch (_) { /* Studio then still shows it as not handed in */ }
            send('studio', { changed: true });
        }, studio.checkFields(pkg), () => uploadFromStudio(group, taskId, pkg));
    }

    /** A shot of Studio that belongs to another task: never uploaded as this one */
    function otherTask(pkg, taskId) {
        const shot = pkg ? studio.list().shots.find((x) => x.package === pkg) : null;
        if (shot && shot.site && shot.site.taskId && shot.site.taskId !== taskId) {
            throw said(409, 'other-task', `这个 ZIP 属于另一个任务（${shot.site.code || shot.site.taskId}），不能上传到这里。`,
                `This ZIP belongs to another task (${shot.site.code || shot.site.taskId}), so it cannot be uploaded here.`);
        }
    }

    /**
     * A shot into Studio from the website (see 'work.toStudio'); open: open it in Studio once it is there. Returns the
     * transfer's id at once
     */
    async function toStudio(taskId, name, code, { open = true } = {}) {
        const group = org();
        const base = `/${encodeURIComponent(group)}/work/tasks/${encodeURIComponent(taskId)}`;
        await studio.setup().catch(() => {});
        const there = studio.list().shots.find((x) => x.site && x.site.taskId === taskId && (!x.site.org || x.site.org === group));
        const quick = async (pkg, extra = {}) => {
            const t = transferStart('down', pkg, { taskId, studio: true });
            const out = open ? await openShot(pkg).catch(() => null) : null;
            t.update({ state: 'done', pct: 100, name: pkg, package: pkg, already: true, opened: Boolean(out && !out.askSwitch), ...(out && out.askSwitch ? { askSwitch: true, current: out.current } : {}), ...extra });
            return { id: t.id };
        };
        // one download per task at a time: a second click (row, detail, "all") follows the one already running
        const going = [...transfers.values()].find((x) => x.info.taskId === taskId && x.info.kind === 'down' && x.info.studio && ['queued', 'running', 'retry'].includes(x.info.state));
        if (going) return { id: going.info.id };
        let row = null;
        if (there && !there.fix) { try { row = await api.get(`${base}/row`); } catch (_) { row = null; } }
        // a returned task whose copy here is the old one (no review notes, not a repair): that copy is kept aside in
        // previous-shots/ and the repair package is fetched, so the old, rejected ZIP is never what goes back
        if (there && !(row && row.state === 'fix' && !there.fix)) return quick(there.package);
        if (there) {
            const now = studio.running() ? studio.readNow() : null;
            if (now && now.package === there.package) {
                const e = new ApiError(409, 'studio-open', 'Close Model3D Studio first: this shot came back to fix and a new copy is needed.');
                e.zh = '请先关闭 Model3D Studio：这个镜头被退回修改，需要下载新的副本。';
                e.en = e.message;
                throw e;
            }
            const aside = path.join(studioRoot, 'previous-shots');
            fs.mkdirSync(aside, { recursive: true });
            fs.renameSync(path.join(studioRoot, 'jobs', there.package), path.join(aside, `${there.package}-${new Date().toISOString().replace(/[:.]/g, '-')}`));
            send('studio', { changed: true });
        }
        if (!row) { try { row = await api.get(`${base}/row`); } catch (_) { row = null; } }
        // the same shot already in Studio from offline work (a USB stick, a ZIP): linked to the task, never downloaded twice
        const pkgName = row && typeof row.pkg === 'string' && NAME_RE.test(row.pkg) ? row.pkg : '';
        const offline = pkgName && studio.list().shots.find((x) => x.package === pkgName && !x.site);
        if (offline) {
            studio.setSite(pkgName, { taskId, org: group, code: str(code, 100) || String(row.code || ''), downloadedAt: '', linkedAt: new Date().toISOString() });
            send('studio', { changed: true });
            return quick(pkgName, { linked: true });
        }
        await mayDownload(base);
        const jobsDir = path.join(studioRoot, 'jobs');
        fs.mkdirSync(jobsDir, { recursive: true });
        const before = new Set(studio.list().shots.map((x) => x.package));
        const own = Boolean(row && (row.state === 'fix' || row.state === 'review'));
        // the name Studio expects: <shot>.zip, or <shot>-repair.zip for a fix (the site's row says which)
        const zipName = row && typeof row.zip === 'string' && /^[a-z0-9]+(?:_[a-z0-9]+)*-\d+(?:-repair)?\.zip$/.test(row.zip) ? row.zip : '';
        // tried again: the whole way from the top (the shot may be in Studio by now, or the task returned meanwhile)
        const again = () => { sameGroup(group); return toStudio(taskId, name, code, { open }); };
        const t = transferStart('down', zipName || safeName(str(name, 200), `${taskId}.zip`), { taskId, studio: true }, again);
        let version = '';
        const fetchTo = (p) => download(api, {
            path: p, dir: jobsDir, name: zipName, fallbackName: safeName(str(name, 200), `${taskId}.zip`), signal: t.signal,
            onVersion: (v) => { version = v; },
            onProgress: (received, total) => t.update({ received, total, pct: total ? Math.min(99, Math.floor((received / total) * 100)) : 0, state: 'running', text: '' }),
            onRetry: (seconds) => t.update({ state: 'retry', text: String(seconds), resumes: true })
        });
        t.turn().then(() => (own ? fetchTo(`${base}/download`) : fetchTo(`${base}/package`).catch((e) => {
            if (e instanceof ApiError && e.status === 404) return fetchTo(`${base}/download`);
            throw e;
        }))).then(async (file) => {
            const unpacked = studio.state().python ? await studio.helper('unpack') : { ok: false, en: 'Model3D Studio is not installed.', zh: '没有安装 Model3D Studio。' };
            const shots = studio.list().shots;
            const stem = path.basename(file).replace(/\.zip$/i, '').replace(/-repair$/i, '').replace(/ \(\d+\)$/, '');
            const fresh = shots.filter((x) => !before.has(x.package));
            const pkg = NAME_RE.test(stem) && shots.some((x) => x.package === stem) ? stem : fresh.length === 1 ? fresh[0].package : '';
            if (!pkg) {
                const why = !unpacked.ok ? unpacked[lang()] || unpacked.en : (unpacked.errors || []).map((e) => e[lang()] || e.en).join(' ') || 'no shot in the ZIP';
                throw new ApiError(422, 'not-a-shot', why);
            }
            // the upload's version number (X-M3D-Version), and whether it is a fix: review.js compares it with the site's latest
            studio.setSite(pkg, { taskId, org: group, code: str(code, 100), downloadedAt: new Date().toISOString(), ...(version ? { version } : {}), ...(row && row.state === 'fix' ? { mode: 'fix' } : {}) });
            // straight into Studio, editable; a shot Studio cannot use says why instead
            const shot = studio.list().shots.find((x) => x.package === pkg);
            const problem = shot && shot.problem ? shot.problem[lang()] || shot.problem.en : '';
            const out = problem || !open ? null : await openShot(pkg).catch(() => null);
            t.update({ state: 'done', pct: 100, path: file, name: pkg, package: pkg, opened: Boolean(out && !out.askSwitch), text: problem, ...(out && out.askSwitch ? { askSwitch: true, current: out.current } : {}) });
            transferNote(true, T().toStudio, pkg);
            send('studio', { changed: true });
        }).catch((err) => {
            const stopped = err instanceof Stopped || (err && err.stopped);
            t.update({ state: stopped ? 'stopped' : 'failed', ...(stopped ? { text: '' } : failed(err)) });
            if (!stopped) transferNote(false, T().toStudioFailed, `${t.info.name}: ${errorText(err)}`);
        }).finally(() => t.done());
        return { id: t.id };
    }

    const org = () => {
        const a = api.account();
        need(a && validId(a.orgId || ''), 'no work group');
        return a.orgId;
    };
    const signedIn = (out) => {
        if (out.account) accountChanged(out.account);
        return out;
    };

    const handlers = {
        /** Something that needs the person now (a call ringing, someone asking to join): a desktop note and the taskbar
         *  flashing, when the window is not in front; a click brings the window back */
        'app.alert': (title, body) => {
            if (win && !win.isDestroyed() && win.isVisible() && win.isFocused()) return false;
            if (win && !win.isDestroyed()) win.flashFrame(true);
            if (!notifyOn() || !Notification.isSupported()) return false;
            const n = new Notification({ title: str(title, 120) || 'Model3D', body: str(body, 200), icon: icon() });
            n.on('click', () => { if (win && !win.isDestroyed()) { win.show(); win.focus(); } });
            n.show();
            return true;
        },
        'app.info': () => ({
            version: app.getVersion(), site: settings.site(), builtIn: Boolean(builtInSite(APP_DIR).siteUrl), lang: lang(), notify: notifyOn(),
            startAtLogin: app.getLoginItemSettings().openAtLogin, packaged: app.isPackaged, online, unread, live: live.online(),
            update: updates ? updates.status() : null, signedIn: activeAccount(), kept: api.signedIn(),
            last: settings.get('last', { screen: '', id: '' }), pcName: settings.get('pcName', ''), reportErrors: settings.get('reportErrors', false) === true
        }),
        /**
         * What the window shows now ({ screen, id }: e.g. { screen: 'chats', id: <conversation> }): reopened there next time,
         * and no notification for the chat being read
         */
        'app.setLast': (o) => {
            const v = { screen: /^[a-z-]{1,30}$/.test(String(o && o.screen || '')) ? String(o.screen) : '', id: validId(String(o && o.id || '')) ? String(o.id) : '' };
            viewing = v;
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
        /** An error in the window, reported when reports are on ({ message, stack }) */
        'app.reportError': async (o) => reporter.report('window', { message: str(o && o.message, 1000), stack: str(o && o.stack, 4000) }),
        /** Go back to the previous app version (its kept installer runs; the app quits): { version } or null when none is kept */
        'app.goBack': () => {
            if (!updates) return null;
            if (busyNow()) throw said(409, 'busy', '请先关闭 Studio 并等传输完成。', 'Close Studio and let the transfers finish first.');
            const out = updates.goBack();
            if (out && out.version) quitting = true;
            return out;
        },
        /** A new site address: kept when a Model3D site answers there */
        'app.setSite': async (value) => {
            const site = cleanSite(value);
            need(site, 'not an address');
            let ok = false;
            try {
                const r = await fetch(`${site}/api/v1/app/release?platform=windows`, { headers: api.clientHeaders(), signal: AbortSignal.timeout(10_000) });
                ok = r.ok && (await r.json()).ok === true;
            } catch (_) { ok = false; }
            if (!ok) throw new ApiError(0, 'not-model3d', 'not a Model3D site');
            if (site !== settings.site()) {
                await api.logout();
                signedOut();
            }
            settings.setSite(site);
            return { site };
        },
        'app.setLang': (v) => { settings.set('lang', v === 'en' ? 'en' : 'zh'); if (tray) tray.setContextMenu(trayMenu()); return lang(); },
        'app.setNotify': (v) => { settings.set('notify', Boolean(v)); return notifyOn(); },
        'app.setStartAtLogin': (v) => { app.setLoginItemSettings({ openAtLogin: Boolean(v), args: ['--hidden'] }); return app.getLoginItemSettings().openAtLogin; },
        /** pressed in Settings: signed out, the one request the app makes */
        'app.checkUpdate': async () => (updates ? updates.check(true) : null),
        'app.installUpdate': () => { if (updates && updates.ready()) { quitting = true; return updates.install(); } return false; },
        'app.openExternal': (url) => {
            const href = externalUrl(url, settings.site());
            need(href, 'not a web address');
            shell.openExternal(href);
            return true;
        },
        'app.showItem': (file) => {
            const known = transferList.list().some((t) => t.path === file);
            need(known, 'unknown file');
            shell.showItemInFolder(file);
            return true;
        },
        /** The window's "Retry" on the offline banner */
        'app.retry': async () => {
            live.poke();
            await api.get('/api/v1/auth/me');
            return true;
        },

        'auth.resume': async () => {
            const out = await api.resume();
            if (out) accountChanged(out.account);
            return out;
        },
        'auth.login': async (email, password) => signedIn(await api.login(str(email, 200), str(password, 500))),
        'auth.twoFactor': async (pendingToken, code) => signedIn(await api.twoFactor(str(pendingToken, 2000), str(code, 20))),
        'auth.code': async (email) => api.codeStart(str(email, 200)),
        'auth.join': async (name, email, note) => api.join(str(name, 100), str(email, 200), str(note, 500)),
        'auth.resend': async (verifyToken) => api.codeResend(str(verifyToken, 2000)),
        'auth.verify': async (verifyToken, code) => signedIn(await api.codeVerify(str(verifyToken, 2000), str(code, 20))),
        'auth.me': async () => {
            const before = api.account();
            const a = await api.me();
            if (!before || before.status !== a.status) accountChanged(a);
            return a;
        },
        /**
         * Before signing out: the shots of tasks in Studio not uploaded yet ({ notUploaded: [{ package, code, taskId, status }] })
         * and the transfers still running. Signing out never deletes a shot or its work
         */
        'auth.logoutCheck': () => ({
            notUploaded: studio.list().shots.filter((x) => x.site && !x.handedIn && x.status !== 'new' && x.status !== 'broken')
                .map((x) => ({ package: x.package, code: x.site.code, taskId: x.site.taskId, status: x.status })),
            transfers: transferList.list().filter((i) => ['queued', 'running', 'retry'].includes(i.state)).length
        }),
        'auth.logout': async () => {
            transferList.cancelAll();
            settings.set('pendingDownloads', {});
            await api.logout();
            signedOut();
            return true;
        },
        /** May this account open the briefs (team leads)? The site's own page decides */
        'auth.canBriefs': async () => {
            try { await api.page('/briefs'); return true; } catch (e) { if (e.status === 403 || e.status === 404) return false; throw e; }
        },

        /**
         * The conversations, pinned first (in pin order, each { pinned }), then the newest message first. When the site cannot
         * be reached: the copy kept here, with { cached: true }
         */
        'chat.list': async () => {
            const a = api.account();
            try {
                const out = await api.get('/chat/api/conversations');
                if (a) chatCache.putList(a.id, out);
                return { ...out, conversations: sortConversations(out.conversations || [], pins()) };
            } catch (e) {
                if (!(a && e instanceof ApiError && e.status === 0 && e.code === 'network')) throw e;
                return { ok: true, cached: true, conversations: sortConversations(chatCache.list(a.id), pins()) };
            }
        },
        'chat.messages': async (id, q) => {
            need(validId(id));
            const query = q && typeof q === 'object' ? (Number(q.after) > 0 ? `?after=${Math.floor(q.after)}` : Number(q.before) > 0 ? `?before=${Math.floor(q.before)}` : '') : '';
            const a = api.account();
            try {
                const out = await api.get(`/chat/api/c/${encodeURIComponent(id)}/messages${query}`);
                if (a) chatCache.putMessages(a.id, id, out);
                return out;
            } catch (e) {
                if (!(a && !query && e instanceof ApiError && e.status === 0 && e.code === 'network')) throw e;
                return { ok: true, cached: true, messages: chatCache.messages(a.id, id) };
            }
        },
        /** Pin a conversation to the top (on) or not: the pins, in order (kept on this PC, per account) */
        'chat.pin': (id, on) => {
            need(validId(id));
            const a = api.account();
            need(a, 'sign in first');
            const list = pins().filter((x) => x !== id);
            if (on) list.unshift(id);
            settings.set(`pins:${a.id}`, list.slice(0, 50));
            return pins();
        },
        /**
         * "Send Studio screenshot": a picture of Blender's window (Model3D Studio), sent as an image into the conversation.
         * 404 'no-studio-window' when Blender's window is not there (or minimised)
         */
        'chat.studioShot': async (id, cid) => {
            need(validId(id) && validId(cid || 'x'));
            const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1920, height: 1200 }, fetchWindowIcons: false });
            const src = sources.find((x) => /blender|model3d studio/i.test(x.name) && !x.thumbnail.isEmpty());
            if (!src) throw said(404, 'no-studio-window', '找不到 Studio 的窗口：请先打开 Studio（不要最小化）。', 'Studio\'s window is not there: open Studio first (not minimised).');
            const png = src.thumbnail.toPNG();
            const name = `studio-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.png`;
            send('chat-file', { id, cid, name, size: png.length });
            const form = new FormData();
            if (cid) form.append('cid', cid);
            form.append('file', new Blob([png], { type: 'image/png' }), name);
            return api.call('POST', `/chat/api/c/${encodeURIComponent(id)}/messages`, form, { timeoutMs: 5 * 60e3 });
        },
        /**
         * Are meetings there on this site (a meeting server is set up)? false hides Meetings. The site's flag
         * (GET /api/v1/app/features { meetings }) when it has one, else what its meeting rooms say ({ enabled })
         */
        'meet.available': async () => {
            if (!api.signedIn()) return false;
            try {
                const f = await api.get('/api/v1/app/features');
                if (f && typeof f.meetings === 'boolean') return f.meetings;
            } catch (e) { if (!(e instanceof ApiError) || (e.status !== 404 && e.status !== 403)) throw e; }
            try { const r = await api.get('/meet/api/rooms'); return !(r && r.enabled === false); } catch (e) {
                if (e instanceof ApiError && [403, 404, 501, 503].includes(e.status)) return false;
                throw e;
            }
        },
        /** mentions: the account ids @mentioned in the text (at most 20; the site keeps only people in the conversation) */
        'chat.send': (id, text, cid, mentions) => {
            need(validId(id) && typeof text === 'string' && text.trim() && validId(cid || 'x'));
            need(mentions === undefined || mentions === null || (Array.isArray(mentions) && mentions.length <= 20 && mentions.every((x) => validId(String(x)))));
            const m = Array.isArray(mentions) && mentions.length ? { mentions: [...new Set(mentions.map(String))] } : {};
            return api.post(`/chat/api/c/${encodeURIComponent(id)}/messages`, { text: text.slice(0, 4000), cid, ...m });
        },
        /** Pick a file and send it ({ cancelled } when none was picked) */
        'chat.sendFile': async (id, cid) => {
            need(validId(id) && validId(cid || 'x'));
            const file = await pickFile();
            if (!file) return { cancelled: true };
            const stat = fs.statSync(file);
            if (stat.size > CHAT_FILE_MAX) throw said(413, 'file-too-large', '文件超过 50 MB，不能发送。', 'The file is larger than 50 MB, so it cannot be sent.');
            send('chat-file', { id, cid, name: path.basename(file), size: stat.size });
            const form = await fileForm({ cid }, 'file', file);
            return api.call('POST', `/chat/api/c/${encodeURIComponent(id)}/messages`, form, { timeoutMs: 15 * 60e3 });
        },
        /**
         * A pasted or dropped image or file, sent as chat.sendFile sends a picked one, with the message's text, shots and
         * @mentions: { name, type, bytes (Uint8Array | ArrayBuffer), text?, shots?: [task ids] (≤5), mentions?: [account ids] (≤20) }.
         * Larger than 50 MB: 413 file-too-large
         */
        'chat.sendData': async (id, cid, o) => {
            need(validId(id));
            const { form, name, size } = chatDataForm(cid, o);
            send('chat-file', { id, cid, name, size });
            return api.call('POST', `/chat/api/c/${encodeURIComponent(id)}/messages`, form, { timeoutMs: 15 * 60e3 });
        },
        'chat.read': (id) => { need(validId(id)); return api.post(`/chat/api/c/${encodeURIComponent(id)}/read`).then(() => { checkUnread(); return true; }); },
        'chat.translate': (id, seq, to) => {
            need(validId(id) && Number.isSafeInteger(seq) && seq > 0);
            return api.post(`/chat/api/c/${encodeURIComponent(id)}/messages/${seq}/translate`, to === 'zh' || to === 'en' ? { to } : {});
        },
        'chat.typing': (id, on) => { need(validId(id)); return live.send('chat.typing', { id, on: Boolean(on) }); },
        'chat.download': (id, seq, name) => {
            need(validId(id) && Number.isSafeInteger(seq) && seq > 0);
            return startDownload({ urlPath: `/chat/files/${encodeURIComponent(id)}/${seq}?download=1`, name: safeName(str(name, 200), `file-${seq}`), meta: { conv: id } });
        },
        /** An image in a message, as a data: address for the window (it loads nothing from the network) */
        'chat.image': async (id, seq) => {
            need(validId(id) && Number.isSafeInteger(seq) && seq > 0);
            const r = await api.authed(`/chat/files/${encodeURIComponent(id)}/${seq}`, { headers: { Accept: 'image/*' } });
            const type = (r.headers.get('content-type') || '').split(';')[0].trim();
            if (!r.ok || !/^image\/(png|jpeg|gif|webp|bmp)$/.test(type) || Number(r.headers.get('content-length') || 0) > IMAGE_MAX) {
                try { await r.body?.cancel(); } catch (_) { /* gone */ }
                return '';
            }
            const buf = Buffer.from(await r.arrayBuffer());
            if (buf.length > IMAGE_MAX) return '';
            return `data:${type};base64,${buf.toString('base64')}`;
        },

        'notices.list': (before) => api.get(`/notices/api?limit=50${/^\d{1,20}$/.test(String(before || '')) ? `&before=${before}` : ''}`),
        'notices.read': (ids) => api.post('/notices/api/read', ids === 'all' ? { all: true } : { ids: (Array.isArray(ids) ? ids : []).map(String).filter((x) => /^\d{1,20}$/.test(x)).slice(0, 500) }),

        /** One tab of the tasker's workbench (the site's page as data): { props: { tabs, rows, paged, summary, … } } */
        'work.page': (tab, pageNo) => {
            need(Object.hasOwn(TABS, tab));
            const q = tab === 'approved' && Number(pageNo) > 1 ? `?page=${Math.floor(pageNo)}` : '';
            return api.page(`/${encodeURIComponent(org())}/work${TABS[tab]}${q}`);
        },
        /** take | release */
        'work.claim': (taskId, action) => {
            need(validId(taskId) && (action === 'take' || action === 'release'));
            const form = new URLSearchParams({ action });
            return api.form(`/${encodeURIComponent(org())}/work/tasks/${encodeURIComponent(taskId)}/claim`, form);
        },
        /** Download a shot's ZIP (downloading claims a free shot, as on the site): asks the site first whether it may */
        'work.download': async (taskId, name, ask) => {
            need(validId(taskId));
            const base = `/${encodeURIComponent(org())}/work/tasks/${encodeURIComponent(taskId)}`;
            await mayDownload(base);
            return startDownload({ urlPath: `${base}/download`, name: '', fallbackName: safeName(str(name, 200), `${taskId}.zip`), ask: Boolean(ask), meta: { taskId } });
        },
        /**
         * Pick the finished ZIP and upload it in pieces; progress and the result come as 'transfer' events. A ZIP Studio's check
         * has not passed is not uploaded at once: the answer is { unchecked: true, token, name, zh, en } and the window asks
         * the tasker; work.upload(taskId, { confirm: token }) then uploads it, marked "not checked"
         */
        'work.upload': async (taskId, o) => {
            need(validId(taskId));
            const group = org();
            if (o && typeof o === 'object' && typeof o.confirm === 'string') {
                const file = uncheckedFiles.get(o.confirm);
                need(file, 'expired');
                uncheckedFiles.delete(o.confirm);
                return uploadPicked(group, taskId, file, { unchecked: true });
            }
            const file = await pickFile({ zip: true });
            if (!file) return { cancelled: true };
            otherTask(packageOfFile(file), taskId);
            if (!passedZip(file)) {
                const token = crypto.randomBytes(12).toString('hex');
                uncheckedFiles.set(token, file);
                const timer = setTimeout(() => uncheckedFiles.delete(token), 10 * 60e3);
                if (timer.unref) timer.unref();
                return {
                    unchecked: true, token, name: path.basename(file),
                    zh: '这个 ZIP 没有通过 Studio 的检查。确定要上传未检查的文件吗？审核人员会看到“未检查”标记。',
                    en: 'This ZIP has not passed the check in Studio. Upload it unchecked anyway? Reviewers will see a "not checked" mark.'
                };
            }
            return uploadPicked(group, taskId, file);
        },

        /**
         * Download a shot into Studio and open it there, editable: the task ZIP into jobs/, unpacked by Studio's own rules, and
         * jobs/<package>/work/site.json { taskId, org, code, downloadedAt } so the app knows which task the shot is (upload,
         * the live situation). A shot of this task already in Studio is opened as it is (no second download over its work);
         * an offline shot of the same name is linked to the task instead of downloaded. The ZIP: a rejected or returned shot's
         * own upload (/download), else the client's pack with its Blender file (/package), else the starter ZIP (/download)
         */
        'work.toStudio': async (taskId, name, code) => {
            need(validId(taskId));
            return toStudio(taskId, name, code);
        },
        /** "Download all my to-do tasks" into Studio: [{ taskId, name?, code? }] (at most 50), two at a time, not opened */
        'work.toStudioAll': async (list) => {
            need(Array.isArray(list) && list.length && list.length <= 50 && list.every((x) => x && validId(String(x.taskId || ''))));
            const ids = [];
            for (const x of list) ids.push((await toStudio(String(x.taskId), x.name, x.code, { open: false })).id);
            return { ids };
        },
        /** A task's download size in bytes before downloading: { size (null when the site does not say), exact (false: about) } */
        'work.size': async (taskId) => {
            need(validId(taskId));
            const base = `/${encodeURIComponent(org())}/work/tasks/${encodeURIComponent(taskId)}`;
            // the site's can-download.json says { size, exact } (the row's size can be 0)
            let size = null;
            let exact = false;
            try {
                const c = await api.get(`${base}/can-download.json`);
                if (Number(c && c.size) > 0) { size = Number(c.size); exact = c.exact !== false; }
            } catch (_) { /* below */ }
            if (size === null) {
                try { const row = await api.get(`${base}/row`); if (Number(row && row.size) > 0) size = Number(row.size); } catch (_) { /* unknown */ }
            }
            return { size, exact };
        },
        /** Upload a shot's passed ZIP from Studio's finished folder (the same pieces as work.upload), then Studio's upload mark */
        'work.fromStudio': async (taskId, pkg) => {
            need(validId(taskId) && NAME_RE.test(String(pkg || '')));
            return uploadFromStudio(org(), taskId, String(pkg));
        },

        'studio.state': () => ({ ...studio.state(), error: studioError }),
        'studio.list': () => studio.listFresh(),
        /** Add shots: kind 'folder' (shot folders, or a folder of them, on a USB stick or a shared folder) or 'zip' */
        'studio.add': async (kind) => {
            await studio.setup().catch(() => {});
            const folders = kind === 'folder';
            const r = await dialog.showOpenDialog(win, {
                title: folders ? T().chooseShots : T().chooseShotZips,
                properties: folders ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections'],
                ...(folders ? {} : { filters: [{ name: T().zip, extensions: ['zip'] }] })
            });
            if (r.canceled || !r.filePaths.length) return { cancelled: true, added: [], there: [], skipped: [], errors: [] };
            return studio.add(r.filePaths);
        },
        /** Open Studio, on this shot ('' for the shot list, 'practice' for the practice shot); { problem: true }: on the shot's first problem */
        'studio.open': async (pkg, o) => openShot(str(pkg, 120), { switch: Boolean(o && o.switch), problem: Boolean(o && o.problem) }),
        'studio.drives': async () => (await studio.helper('drives')).drives || [],
        /** Copy the passed ZIPs not handed in yet (or this shot's) onto a USB stick, Studio's way */
        'studio.handIn': async (drive, pkg) => {
            need(/^[A-Z]:\\?$/i.test(String(drive || '')) && (!pkg || NAME_RE.test(String(pkg))));
            const out = await studio.helper('hand-in', String(drive).slice(0, 2), ...(pkg ? [String(pkg)] : []));
            send('studio', { changed: true });
            return out;
        },
        'studio.selftest': () => studio.studioPy('selftest'),
        /** A signed Studio update (studio-update-x.y.z.zip from the coordinator): Studio checks its signature and installs it */
        'studio.update': async () => {
            need(!studio.running(), 'close Studio first');
            const r = await dialog.showOpenDialog(win, { title: T().chooseStudioUpdate, properties: ['openFile'], filters: [{ name: T().zip, extensions: ['zip'] }] });
            const file = r.canceled ? '' : r.filePaths[0] || '';
            if (!file) return { cancelled: true };
            need(/^studio-update-\d+\.\d+\.\d+\.zip$/i.test(path.basename(file)), 'not a studio-update ZIP');
            const to = path.join(studioRoot, path.basename(file));
            if (path.resolve(file).toLowerCase() !== path.resolve(to).toLowerCase()) fs.copyFileSync(file, to);
            const out = await studio.studioPy('update');
            send('studio', { changed: true });
            return out;
        },
        'studio.goBack': async () => { need(!studio.running(), 'close Studio first'); return studio.studioPy('go-back'); },
        'studio.guide': async () => {
            const p = studio.guide(lang());
            need(p, 'no guide');
            await shell.openPath(p);
            return true;
        },
        'studio.folder': async (which) => {
            const dir = path.join(studioRoot, ['jobs', 'finished', 'help'].includes(which) ? which : '');
            fs.mkdirSync(dir, { recursive: true });
            await shell.openPath(dir);
            return true;
        },
        'studio.now': () => nowState(),
        /**
         * Team now (team leaders and admins): { ok, allowed, fetchedAt, taskers: [{ accountId, name, teamId, studioOpen, taskId,
         * code, step, checking, score, outcome, active, at }] } (at: when the site last heard of them). Live changes come as
         * 'team-now' events with the same shape (and as 'live' { event: 'now' })
         */
        'team.now': async () => teamNow.fetch(),
        /**
         * The team's day (team leaders: their teams; admins: every team): { ok, day, teams: [{ id, name, members: [{ accountId,
         * name, claimed, uploaded, teamPassed, teamReturned, approved, rejected, average }], totals }] }. date: YYYY-MM-DD,
         * none for today. Others get 403 forbidden
         */
        'team.day': async (date) => {
            need(date === undefined || date === null || date === '' || DAY_RE.test(String(date)));
            return api.get(`/api/v1/app/day${date ? `?date=${date}` : ''}`);
        },
        /** The team's day as a CSV file (activity-<day>.csv), saved like other downloads: { id } of the transfer, or { cancelled } */
        'team.dayCsv': async (date, ask) => {
            need(date === undefined || date === null || date === '' || DAY_RE.test(String(date)));
            return startDownload({ urlPath: `/api/v1/app/day.csv${date ? `?date=${date}` : ''}`, name: '', fallbackName: `activity-${date || 'today'}.csv`, ask: Boolean(ask), meta: { day: date || '' } });
        },
        /** The tasker's own scores by week, oldest first: { ok, weeks: [{ week, count, scored, average, studioAverage }] } (weeks 1..26) */
        'me.scores': async (weeks) => {
            const n = weeks === undefined || weeks === null ? 8 : Math.floor(Number(weeks));
            need(Number.isFinite(n) && n >= 1 && n <= 26);
            return api.get(`/api/v1/app/scores?weeks=${n}`);
        },
        /**
         * Uploaded shots waiting for review, for team leaders, reviewers and admins: the site's review desks as data
         * (/reviewer: the project's reviewers and admins; /team/review: team leaders and team reviewers), one list.
         * status: 'pending' (default) | 'approved' | 'rejected' | 'all'. → { allowed, desks: ['reviewer' | 'team'], items: [{
         * taskId, code, name, project, worker, org, state, revision, at, desk, file, canReview, busyBy, url }] } (url: the
         * upload's address for studio.review). allowed: false when neither desk lets this person in (and signed out: no network)
         */
        'review.list': (status) => reviewList(api, status),
        /**
         * A task's latest Blender work into Studio for any signed-in role: { org?, taskId, url?, mode?: 'review' | 'fix' }.
         * review: a read-only copy, opened read-only; fix: a working shot linked to the task, opened editable (src/main/review.js).
         * org: the task's work group; left out by an admin or project reviewer who has none
         */
        'studio.review': async (o) => {
            need(o && typeof o === 'object', 'bad request');
            const out = await review.run({ org: o.org, taskId: o.taskId, url: o.url, mode: o.mode, code: o.code });
            lookAtStudio();
            send('studio', { changed: true });
            return out;
        },

        /**
         * After sign-in: offline shots (no task yet) whose names match this person's tasks, to link ({ link: [{ package, taskId,
         * code, state }] }), and linked shots passed but not uploaded the app has not asked about yet ({ ask: [{ package,
         * taskId, code, zip }] }). Nothing is uploaded by itself
         */
        'studio.matchTasks': async () => {
            const group = org();
            const rows = [];
            for (const tab of ['', '/fix']) {
                try { rows.push(...((await api.page(`/${encodeURIComponent(group)}/work${tab}`)).props?.rows || [])); } catch (_) { /* that tab */ }
            }
            const byPkg = new Map(rows.filter((r) => r && typeof r.pkg === 'string').map((r) => [r.pkg, r]));
            const byId = new Map(rows.filter((r) => r && r.id).map((r) => [String(r.id), r]));
            const shots = studio.list().shots;
            const asked = settings.get('askedUpload', {});
            return {
                link: shots.filter((x) => !x.site && byPkg.has(x.package)).map((x) => { const r = byPkg.get(x.package); return { package: x.package, taskId: String(r.id), code: String(r.code || ''), state: String(r.state || '') }; }),
                // only tasks still to do or returned (never one waiting for review or done), and for a returned one only its repair
                ask: shots.filter((x) => x.site && (!x.site.org || x.site.org === group) && x.zip && !x.handedIn && asked[x.package] !== x.zip.name
                    && byId.has(x.site.taskId) && (byId.get(x.site.taskId).state !== 'fix' || x.fix))
                    .map((x) => ({ package: x.package, taskId: x.site.taskId, code: x.site.code, zip: x.zip.name }))
            };
        },
        /** Link an offline shot to a task (its work/site.json), so it uploads to that task */
        'studio.link': async (pkg, taskId, code) => {
            need(NAME_RE.test(String(pkg || '')) && validId(String(taskId || '')));
            const shot = studio.list().shots.find((x) => x.package === pkg);
            need(shot && !shot.site, 'not an offline shot');
            studio.setSite(String(pkg), { taskId: String(taskId), org: org(), code: str(code, 100), downloadedAt: '', linkedAt: new Date().toISOString() });
            send('studio', { changed: true });
            return true;
        },
        /** The tasker answered "upload this shot?" (yes or no): not asked again for this ZIP */
        'studio.askedUpload': async (pkg) => {
            need(NAME_RE.test(String(pkg || '')));
            const shot = studio.list().shots.find((x) => x.package === pkg);
            const asked = settings.get('askedUpload', {});
            asked[pkg] = shot && shot.zip ? shot.zip.name : '';
            const keys = Object.keys(asked);
            for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete asked[k];
            settings.set('askedUpload', asked);
            return true;
        },
        /** A newer Studio on the site? { current, latest: { version, size } | null, available } (signed in only) */
        'studio.updateCheck': async () => {
            need(api.signedIn(), 'sign in first');
            const current = studio.state().version || '0.0.0';
            const out = await api.get(`/api/v1/app/release?platform=studio&version=${encodeURIComponent(current)}`);
            const latest = out && out.latest && /^\d+\.\d+\.\d+$/.test(String(out.latest.version)) ? { version: String(out.latest.version), size: Number(out.latest.size) || 0 } : null;
            return { current, latest, available: Boolean(latest && compareVersions(latest.version, current) > 0) };
        },
        /**
         * Download the newer Studio from the site (studio-update-x.y.z.zip, its SHA-256 checked) and install it with Studio's own
         * update (which checks its signature and keeps the version before for going back). Studio must be closed
         */
        'studio.updateFromSite': async () => {
            need(api.signedIn(), 'sign in first');
            if (studio.running()) throw said(409, 'studio-open', '请先关闭 Model3D Studio。', 'Close Model3D Studio first.');
            const current = studio.state().version || '0.0.0';
            const out = await api.get(`/api/v1/app/release?platform=studio&version=${encodeURIComponent(current)}`);
            const l = out && out.latest;
            const version = l ? String(l.version || '') : '';
            const url = l ? String(l.url || '') : '';
            if (!l || !/^\d+\.\d+\.\d+$/.test(version) || compareVersions(version, current) <= 0) return { updated: false, current };
            need(/^\/app\/download\/studio\/studio-update-\d+\.\d+\.\d+\.zip$/.test(url), 'not a Studio update');
            const name = `studio-update-${version}.zip`;
            const t = transferStart('down', name, { studioUpdate: true });
            try {
                await t.turn();
                const file = await download(api, {
                    path: url, dir: studioRoot, name, signal: t.signal, sha256: String(l.sha256 || ''),
                    onProgress: (received, total) => t.update({ received, total, pct: total ? Math.min(99, Math.floor((received / total) * 100)) : 0, state: 'running' })
                });
                t.update({ state: 'done', pct: 100, path: file });
            } catch (err) {
                t.update({ state: err instanceof Stopped ? 'stopped' : 'failed', ...failed(err) });
                throw err;
            } finally { t.done(); }
            const done = await studio.studioPy('update');
            send('studio', { changed: true });
            return { updated: true, version, result: done };
        },

        'briefs.list': () => api.page('/briefs'),
        'briefs.get': (id) => { need(validId(id)); return api.page(`/briefs/${encodeURIComponent(id)}`); },
        'briefs.feedback': (id, text) => {
            need(validId(id) && typeof text === 'string' && text.trim());
            return api.form(`/briefs/${encodeURIComponent(id)}/feedback`, new URLSearchParams({ text: text.slice(0, 4000) }));
        },
        'briefs.sample': async (id, note) => {
            need(validId(id));
            const file = await pickFile();
            if (!file) return { cancelled: true };
            send('brief-sample', { id, name: path.basename(file), size: fs.statSync(file).size });
            const form = await fileForm({ note: str(note, 1000) }, 'sample', file);
            return api.form(`/briefs/${encodeURIComponent(id)}/sample`, form, { timeoutMs: 60 * 60e3 });
        },
        'briefs.file': (id, kind, idx, name) => {
            need(validId(id) && ['docs', 'demoVideos', 'demoResults', 'samples'].includes(kind) && Number.isSafeInteger(idx) && idx >= 0);
            return startDownload({ urlPath: `/briefs/${encodeURIComponent(id)}/file/${kind}/${idx}?dl=1`, name: '', fallbackName: safeName(str(name, 200), 'file') });
        },

        // ---------- The site's own pages, shown in the window (only the addresses src/rules.js sitePath lists) ----------
        /**
         * A page's data (GET), or a form sent from a page (POST, urlencoded text) and the page it leads to. Redirects are
         * followed while they stay on app pages; one elsewhere answers { external: path } (the window opens it in the browser)
         */
        'site.visit': async (url, o) => {
            const post = Boolean(o && o.method === 'POST');
            const first = sitePath(post ? 'form' : 'page', url);
            need(first, 'not an app page');
            const from = o && sitePath('page', o.from);
            const headers = { 'X-M3D-Page': '1', ...(from ? { 'X-M3D-From': from } : {}) };
            let at = first;
            let r = await api.authed(first, post ? { method: 'POST', headers, body: new URLSearchParams(str(o.body, 200_000)) } : { headers });
            for (let i = 0; r.status >= 300 && r.status < 400; i++) {
                const to = redirectPath(r, settings.site());
                try { await r.arrayBuffer(); } catch (_) { /* gone */ }
                const next = sitePath('page', to);
                if (!next || i > 4) return { external: to || '/' };
                at = next;
                r = await api.authed(next, { headers: { 'X-M3D-Page': '1' } });
            }
            const body = await bodyOf(r);
            if (!body || typeof body !== 'object' || !body.page) throw errorOf(r.status, body);
            if (body.page === 'no-access') throw new ApiError(403, 'no-access');
            return { page: body, url: at, redirected: at !== first, status: r.status };
        },
        /** A JSON call a page makes: { status, data } as the site answered it (the window reads errors the site's way) */
        'site.call': async (method, url, data) => {
            need(['GET', 'POST', 'PUT'].includes(method), 'bad method');
            const p = sitePath(method, url);
            need(p, 'not an app address');
            let body;
            const headers = {};
            if (method !== 'GET' && data && typeof data === 'object') {
                if (data.json !== undefined) {
                    body = JSON.stringify(data.json);
                    headers['Content-Type'] = 'application/json';
                } else if (data.form && typeof data.form === 'object') {
                    body = new URLSearchParams(Object.entries(data.form).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)]));
                }
                need(!body || String(body).length <= 200_000, 'too long');
            }
            const r = await api.authed(p, { method, headers, body });
            // a redirect to the sign-in page is a sign-out; any other (a form's POST → 303 to its page) is the call done:
            // answered as a success with no body and where it leads (not followed: that page is HTML, not this call's JSON)
            if (r.status >= 300 && r.status < 400) {
                const to = redirectPath(r, settings.site());
                try { await r.arrayBuffer(); } catch (_) { /* gone */ }
                if (!to || /^\/(login|signin)(\/|\?|$)/.test(to)) return { status: 401, data: null };
                return { status: 200, data: null, redirect: to };
            }
            if (/^\/chat\/api\/c\/[^/]+\/(read|messages)$/.test(p.split('?')[0]) && method === 'POST') checkUnread();
            const answer = await bodyOf(r);
            // a call's join answer names its media server (LiveKit): the window may reach that one, nothing else
            if (method === 'POST' && CALL_JOIN.test(p.split('?')[0]) && answer && typeof answer.url === 'string' && answer.token) allowMedia(answer.url);
            return { status: r.status, data: answer };
        },
        /** A file from a page (a shot's source, a result, a brief's file, a chat file) saved into the downloads folder */
        'site.download': (url, name) => {
            const p = sitePath('file', url);
            need(p, 'not a file address');
            return startDownload({ urlPath: p, name: '', fallbackName: safeName(str(name, 200), 'download') });
        },

        'transfer.list': () => transferList.list(),
        'transfer.cancel': (id) => {
            const t = transferList.get(id);
            if (t && t.info.pendingKey) forgetPending(t.info.pendingKey);
            return transferList.cancel(id);
        },
        'transfer.clear': () => transferList.clear(),
        /** Try a failed transfer again, started afresh the same way (an upload's checks run again): { id } of the new one, or null */
        'transfer.retry': (id) => {
            need(typeof id === 'string' && /^[0-9a-f]{12}$/.test(id));
            return transferList.retry(id);
        }
    };

    const LOCAL_CHANNEL = /^(studio|transfer|app|settings)\./;
    // Every channel the preload lists has a handler here and nothing else is answered (test/bridge.test.js checks both lists)
    for (const name of CHANNELS) {
        const fn = handlers[name];
        if (!fn) throw new Error(`no handler for ${name}`);
        ipcMain.handle(`m3d:${name}`, async (e, ...args) => {
            if (!win || e.sender !== win.webContents || !String(e.senderFrame?.url || '').startsWith('app://m3d/')) return { ok: false, error: { status: 403, code: 'forbidden', message: 'forbidden' } };
            try {
                const value = await fn(...args);
                // only an answer that came from the site says it is back (local calls such as studio.list run every few seconds)
                if (!LOCAL_CHANNEL.test(name) && name !== 'app.setSite' && name !== 'auth.logout') setOnline(true);
                return { ok: true, value: value === undefined ? null : value };
            } catch (err) {
                const status = err instanceof ApiError || err instanceof PieceError ? err.status : 500;
                const code = err instanceof ApiError ? err.code : 'error';
                if (status === 0 && code === 'network') setOnline(false);
                const words = err && typeof err.zh === 'string' && typeof err.en === 'string' ? { zh: err.zh, en: err.en } : {};
                if (status >= 500 && !(err instanceof ApiError)) reporter.report(name, err).catch(() => {});
                return { ok: false, error: { status, code, message: String(err && (err.said || err.message) || 'error').slice(0, 1000), retryAfter: err && err.retryAfter, ...words, hint: hintOf(err), ...(err && err.data && typeof err.data.page === 'string' ? { page: err.data.page } : {}) } };
            }
        });
    }

    // ---------- Window ----------
    function createWindow() {
        const bounds = settings.get('bounds', { width: 1280, height: 820 });
        win = new BrowserWindow({
            ...bounds, minWidth: 960, minHeight: 620, show: false, icon: icon(), title: 'Model3D', autoHideMenuBar: true,
            backgroundColor: '#f5f6f8',
            webPreferences: {
                preload: path.join(__dirname, '..', 'preload.js'),
                contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false,
                webviewTag: false, navigateOnDragDrop: false, backgroundThrottling: false
            }
        });
        win.removeMenu();
        if (settings.get('maximized', false)) win.maximize();
        win.once('ready-to-show', () => { if (!process.argv.includes('--hidden')) win.show(); });
        const remember = () => {
            if (!win.isMaximized() && !win.isMinimized()) settings.set('bounds', win.getBounds());
            settings.set('maximized', win.isMaximized());
        };
        win.on('resize', remember);
        win.on('move', remember);
        win.on('focus', () => { win.flashFrame(false); checkUnread(); live.poke(); });
        // Closing hides it: messages keep coming. Quit from the tray
        win.on('close', (e) => {
            if (quitting) return;
            e.preventDefault();
            win.hide();
            if (!told && Notification.isSupported()) {
                told = true;
                new Notification({ title: T().stillRunning, body: T().stillRunningBody, icon: icon() }).show();
            }
        });
        const wc = win.webContents;
        // The window never goes anywhere: links open in the person's browser (the window asks: app.openExternal)
        wc.on('will-navigate', (e, url) => { if (!url.startsWith('app://m3d/')) e.preventDefault(); });
        wc.on('will-redirect', (e, url) => { if (!url.startsWith('app://m3d/')) e.preventDefault(); });
        wc.setWindowOpenHandler(({ url }) => {
            const href = externalUrl(url);
            if (href && !url.startsWith('app:')) shell.openExternal(href);
            return { action: 'deny' };
        });
        wc.on('will-attach-webview', (e) => e.preventDefault());
        wc.on('render-process-gone', (_e, d) => { reporter.report('window', { message: `window gone: ${d && d.reason}` }).catch(() => {}); });
        win.loadURL('app://m3d/index.html');
    }

    function show() {
        if (!win || win.isDestroyed()) {
            createWindow();
            win.once('ready-to-show', () => win.show());
            return;
        }
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
    }

    /** Busy: Studio (Blender) is open, or a transfer is queued or moving (an update waits; quitting asks) */
    const busyNow = () => studio.running() || transferList.busy();
    /** One line for the tray: online or not, unread messages, transfers, Studio */
    function statusLine() {
        const t = T();
        const moving = transferList.list().filter((i) => ['queued', 'running', 'retry'].includes(i.state)).length;
        const parts = [!activeAccount() ? t.offlineTasker : online ? t.online : t.offline];
        if (unread) parts.push(t.unread(unread));
        if (moving) parts.push(t.transfers(moving));
        if (studioWasOpen) parts.push(t.studioOpen);
        return parts.join(' · ');
    }
    function quitApp() {
        const moving = transferList.list().filter((i) => ['queued', 'running', 'retry'].includes(i.state)).length;
        if (moving) {
            const pick = dialog.showMessageBoxSync({ type: 'warning', buttons: [T().quitAnyway, T().keepRunning], defaultId: 1, cancelId: 1, title: 'Model3D', message: T().quitWhileMoving(moving) });
            if (pick !== 0) return;
        }
        quitting = true;
        app.quit();
    }
    function trayMenu() {
        return Menu.buildFromTemplate([
            { label: T().open, click: show },
            { label: statusLine(), click: show },
            { type: 'separator' },
            ...(updates && updates.ready() ? [{ label: T().restartUpdate, click: () => { quitting = true; updates.install(); } }] : []),
            { label: T().checkUpdates, click: () => { show(); send('open', { screen: 'settings' }); updates && updates.check(true); } },
            { label: T().startAtLogin, type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin, click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked, args: ['--hidden'] }) },
            { type: 'separator' },
            { label: T().quit, click: quitApp }
        ]);
    }

    /**
     * app://m3d/<file>: the built window files (src/renderer/dist), with the strict content policy. Two more kinds of address:
     * an app page (/g/work, /chat …) is the window itself again (index.html, after a reload), and the pictures and videos the
     * site's pages show (src/rules.js sitePath 'media') are fetched from the site here, signed in, and passed on
     */
    // ---------- Calls: the media server the site named, and the camera, microphone and screen for this window only ----------
    const CALL_JOIN = /^\/(chat\/api\/c\/[^/]+\/call|chat\/api\/calls\/[^/]+\/join|meet\/api\/r\/[^/]+\/join)$/;
    const mediaHosts = new Set();
    function allowMedia(url) {
        try {
            const u = new URL(url);
            if (u.protocol === 'wss:' || u.protocol === 'https:') mediaHosts.add(u.host.toLowerCase());
        } catch (_) { /* not an address */ }
    }
    function mayLoad(url) {
        if (/^(app|devtools|chrome-extension|data|blob|mediastream):/.test(url)) return true;
        try {
            const u = new URL(url);
            return (u.protocol === 'wss:' || u.protocol === 'https:') && mediaHosts.has(u.host.toLowerCase());
        } catch (_) { return false; }
    }
    const isAppWindow = (wc) => Boolean(win && !win.isDestroyed() && wc && wc === win.webContents && String(wc.getURL()).startsWith('app://m3d/'));
    const MEDIA_ASKS = ['media', 'display-capture', 'speaker-selection'];

    const HEADERS = { 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };
    const MEDIA_TYPE = /^(image\/(png|jpeg|gif|webp|avif|bmp)|video\/(mp4|webm|quicktime))(;|$)/i;
    async function serveUi(request) {
        let u;
        try { u = new URL(request.url); } catch (_) { return new Response('Not found', { status: 404 }); }
        const media = sitePath('media', u.pathname + u.search);
        if (media && !UI_FILE.test(u.pathname)) return serveMedia(request, media);
        let rel;
        try { rel = decodeURIComponent(u.pathname).replace(/^\/+/, '') || 'index.html'; } catch (_) { rel = ''; }
        rel = rel.replace(/^static\/(img|fonts)\//, '$1/');
        let file = path.normalize(path.join(UI_DIR, rel));
        // the site's pages and the app's own (/desk/…) are all the one window (index.html, after a reload); a file the window
        // carries (app.js, styles.css, fonts, pictures) is always that file
        const carried = rel && file.startsWith(UI_DIR + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile();
        if (rel && !carried && !media && (sitePath('page', u.pathname) || /^\/desk\/[a-z]+$/.test(u.pathname))) {
            rel = 'index.html';
            file = path.join(UI_DIR, rel);
        }
        if (!rel || !file.startsWith(UI_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
            // a picture of the site's the app does not carry (examples on the workbench): from the site, signed in only
            return media ? serveMedia(request, media) : new Response('Not found', { status: 404 });
        }
        const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
        return new Response(fs.readFileSync(file), { headers: { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', ...HEADERS } });
    }
    const UI_FILE = /^\/(index\.html|app\.js|styles\.css|icon\.png|fonts\/|img\/|static\/(img|fonts)\/|desk\/)/;
    async function serveMedia(request, p) {
        if (!api.account() && !api.accessToken()) return new Response('', { status: 404 });
        const range = request.headers.get('range');
        try {
            const r = await api.authed(p, { headers: { Accept: 'image/*,video/*', ...(range && /^bytes=\d*-\d*$/.test(range) ? { Range: range } : {}) } });
            const type = r.headers.get('content-type') || '';
            if ((r.status !== 200 && r.status !== 206) || !MEDIA_TYPE.test(type)) {
                try { await r.arrayBuffer(); } catch (_) { /* gone */ }
                return new Response('', { status: 404 });
            }
            const headers = { 'Content-Type': type, ...HEADERS };
            for (const h of ['content-length', 'content-range', 'accept-ranges']) { const v = r.headers.get(h); if (v) headers[h] = v; }
            return new Response(r.body, { status: r.status, headers });
        } catch (_) {
            return new Response('', { status: 404 });
        }
    }

    app.on('second-instance', show);
    app.on('before-quit', () => { quitting = true; if (updates) updates.quitting(); live.stop(); studio.stopWatching(); });
    app.on('window-all-closed', () => { if (quitting) app.quit(); });
    app.on('activate', show);
    // Nothing else may open a window or a web view
    app.on('web-contents-created', (_e, contents) => {
        contents.on('will-attach-webview', (ev) => ev.preventDefault());
        contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    });

    app.whenReady().then(() => {
        if (process.platform === 'win32') app.setAppUserModelId('cn.model3d.desktop');
        protocol.handle('app', serveUi);
        // The camera, the microphone and the screen for calls, to the app's own window (app://m3d) only, and no other
        // permission (notifications come from this process)
        session.defaultSession.setPermissionRequestHandler((wc, p, done) => done(MEDIA_ASKS.includes(p) && isAppWindow(wc)));
        session.defaultSession.setPermissionCheckHandler((wc, p) => MEDIA_ASKS.includes(p) && isAppWindow(wc));
        session.defaultSession.setDevicePermissionHandler(() => false);
        // sharing the screen in a call: the first whole screen (Electron has no picker of its own)
        session.defaultSession.setDisplayMediaRequestHandler((request, done) => {
            if (!win || win.isDestroyed() || !String(request.securityOrigin || '').startsWith('app://m3d')) return done({});
            desktopCapturer.getSources({ types: ['screen'] }).then((sources) => done(sources[0] ? { video: sources[0] } : {}), () => done({}));
        });
        // The window loads nothing from the network itself, but the media server of a call it joined
        session.defaultSession.webRequest.onBeforeRequest((details, done) => done({ cancel: !mayLoad(details.url) }));
        createWindow();
        // Model3D Studio: the folders, and the app inside it from the installer when its version differs
        studio.setup().then(() => { studioError = null; send('studio', { changed: true }); }, (err) => {
            studioError = { zh: err.zh || String(err.message || err), en: err.en || String(err.message || err) };
            send('studio', { changed: true });
        });
        studio.watch((now) => { nowValue = now; if (now && now.package) lastPackage = now.package; nowShare.update(now); sendNow(); });
        lookAtStudio();
        setInterval(lookAtStudio, 5000);
        updates = createUpdates({
            site: () => settings.site(),
            release: (pressed) => api.get(`/api/v1/app/release?platform=windows&version=${encodeURIComponent(app.getVersion())}`, { anyway: Boolean(pressed) }),
            may: activeAccount,
            texts: T, icon,
            onChange: (status) => { send('update', status); if (tray) tray.setContextMenu(trayMenu()); },
            beforeInstall: () => { quitting = true; },
            busy: busyNow
        });
        tray = new Tray(nativeImage.createFromPath(path.join(APP_DIR, 'build', 'tray.png')));
        tray.setToolTip('Model3D');
        tray.setContextMenu(trayMenu());
        tray.on('click', show);
        updates.start();
        setInterval(() => checkUnread(), UNREAD_MS);
    }).catch((err) => {
        dialog.showErrorBox('Model3D', String(err && err.stack || err));
        app.exit(1);
    });
}
