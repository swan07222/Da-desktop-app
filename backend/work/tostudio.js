'use strict';

// A task's shot from the site into Studio (channels work.toStudio and work.toStudioAll): downloaded as a transfer, unpacked by
// Studio's own rules, linked to its task (work/site.json) and opened. A shot returned for fixing replaces the old copy only
// once the new one is complete (studio/repairs.js). workflow.js puts it together

const fs = require('fs');
const path = require('path');
const { stageReplacement } = require('../studio/repairs');
const { taskPath } = require('../shared/rules');
const { ApiError } = require('../net/api');
const { download, Stopped, isStopped, safeName } = require('../transfers/files');
const { NAME_RE, SHOT_ZIP_RE, isActive, pct, zipStem } = require('../shared/shots');
const { str, failed, errorText } = require('../shared/helpers');

const STUDIO_LOOK_MS = 2000;
const wait = (ms, signal) => new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); if (signal) signal.removeEventListener('abort', done); resolve(undefined); }
    if (signal) signal.addEventListener('abort', done, { once: true });
});

/**
 * The one shot a ZIP brought: the one its name says, else what Studio says this very ZIP made (a helper of an older Studio
 * does not say), else the only shot that is new; '' when none can be told apart. before: the shots there before the unpack
 */
function unpackedShot(file, before, unpacked, shots) {
    const stem = zipStem(file);
    if (NAME_RE.test(stem) && shots.some((x) => x.package === stem)) return stem;
    const made = unpacked && unpacked.unpacked && Array.isArray(unpacked.unpacked[path.basename(file)])
        ? unpacked.unpacked[path.basename(file)].filter((p) => typeof p === 'string' && shots.some((x) => x.package === p)) : null;
    if (made) return made.length === 1 ? made[0] : '';
    const fresh = shots.filter((x) => !before.has(x.package) && !x.site);
    return fresh.length === 1 ? fresh[0].package : '';
}

/** org(), sameGroup(group), mayDownload(base): workflow.js's checks */
function createToStudio(ctx, { org, sameGroup, mayDownload }) {
    const { api, studio, studioRoot, send, lang, T, openShot, transferList, transferStart, transferNote } = ctx;
    /** The transfer already bringing this task's shot into Studio, if one is */
    const comingFor = (taskId) => [...transferList.values()].find((x) => x.info.taskId === taskId && x.info.kind === 'down' && x.info.studio && isActive(x.info.state));

    /**
     * A shot into Studio from the website (see 'work.toStudio'); open: open it in Studio once it is there. Returns the
     * transfer's id at once
     */
    async function toStudio(taskId, name, code, { open = true } = {}) {
        const session = api.sessionSignal();
        const group = org();
        const base = taskPath(group, taskId);
        await studio.setup().catch(() => {});
        session.throwIfAborted();
        const there = studio.list().shots.find((x) => x.site && x.site.taskId === taskId && (!x.site.org || x.site.org === group));
        const quick = async (pkg, extra = {}) => {
            const t = transferStart('down', pkg, { taskId, studio: true });
            const out = open ? await openShot(pkg).catch(() => null) : null;
            t.update({ state: 'done', pct: 100, name: pkg, package: pkg, already: true, opened: Boolean(out && !out.askSwitch), ...(out && out.askSwitch ? { askSwitch: true, current: out.current } : {}), ...extra });
            return { id: t.id };
        };
        // one download per task at a time: a second click (row, detail, "all") follows the one already running
        const going = comingFor(taskId);
        if (going) return { id: going.info.id };
        let row = null;
        if (there && !there.fix) { try { row = await api.get(`${base}/row`); } catch (_) { row = null; } }
        session.throwIfAborted();
        // a returned task whose copy here is the old one (no review notes, not a repair): that copy is kept aside in
        // previous-shots/ and the repair package is fetched, so the old, rejected ZIP is never what goes back
        if (there && !(row && row.state === 'fix' && !there.fix)) return quick(there.package);
        function ensureClosed() {
            const now = studio.running() ? studio.readNow() : null;
            if (now && now.package === there.package) {
                const e = new ApiError(409, 'studio-open', 'Close Ybtianke Studio first: this shot came back to fix and a new copy is needed.');
                e.zh = '请先关闭 Ybtianke Studio：这个镜头被退回修改，需要下载新的副本。';
                e.en = e.message;
                throw e;
            }
        }
        if (there) ensureClosed();
        if (!row) { try { row = await api.get(`${base}/row`); } catch (_) { row = null; } }
        session.throwIfAborted();
        // the same shot already in Studio from offline work (a USB stick, a ZIP): linked to the task, never downloaded twice
        const pkgName = row && typeof row.pkg === 'string' && NAME_RE.test(row.pkg) ? row.pkg : '';
        const offline = pkgName && studio.list().shots.find((x) => x.package === pkgName && !x.site);
        if (offline) {
            studio.setSite(pkgName, { taskId, org: group, code: str(code, 100) || String(row.code || ''), downloadedAt: '', linkedAt: new Date().toISOString() });
            send('studio', { changed: true });
            return quick(pkgName, { linked: true });
        }
        await mayDownload(base);
        session.throwIfAborted();
        const jobsDir = path.join(studioRoot, 'jobs');
        // Blender watches jobs/. A returned shot must stay usable until a complete replacement exists.
        const downloadDir = there ? path.join(studioRoot, 'incoming-repairs') : jobsDir;
        fs.mkdirSync(downloadDir, { recursive: true });
        // (another click may have started it while the site was asked)
        const started = comingFor(taskId);
        if (started) return { id: started.info.id };
        const own = Boolean(row && (row.state === 'fix' || row.state === 'review'));
        // the name Studio expects: <shot>.zip, or <shot>-repair.zip for a fix (the site's row says which)
        const zipName = row && typeof row.zip === 'string' && SHOT_ZIP_RE.test(row.zip) ? row.zip : '';
        // tried again: the whole way from the top (the shot may be in Studio by now, or the task returned meanwhile)
        const again = () => { sameGroup(group); return toStudio(taskId, name, code, { open }); };
        const t = transferStart('down', zipName || safeName(str(name, 200), `${taskId}.zip`), { taskId, studio: true }, again);
        let version = '';
        let backup = null;
        let receivedName = zipName;
        const fetchTo = (p, signal) => download(api, {
            path: p, dir: downloadDir, name: receivedName, onName: n => { receivedName = n; t.update({ name: n }); }, fallbackName: safeName(str(name, 200), `${taskId}.zip`), signal,
            onVersion: (v) => { version = v; },
            onProgress: (received, total) => t.update({ received, total, pct: pct(received, total), state: 'running', text: '' }),
            onRetry: (seconds) => t.update({ state: 'retry', text: String(seconds), resumes: true })
        });
        t.run((signal) => (own ? fetchTo(`${base}/download`, signal) : fetchTo(`${base}/package`, signal).catch((e) => {
            if (e instanceof ApiError && e.status === 404) return fetchTo(`${base}/download`, signal);
            throw e;
        }))).then((file) => {
            t.signal.throwIfAborted();
            if (there) {
                ensureClosed();
                backup = stageReplacement(studioRoot, there.package, file);
                file = backup.target;
                send('studio', { changed: true });
            }
            return intoStudio(file, pkgName, t.signal);
        }).then(async ({ file, before, unpacked }) => {
            t.signal.throwIfAborted();
            const pkg = unpackedShot(file, before, unpacked, studio.list().shots);
            if (!pkg) {
                const why = !unpacked.ok ? unpacked[lang()] || unpacked.en : (unpacked.errors || []).map((e) => e[lang()] || e.en).join(' ') || 'no shot in the ZIP';
                throw new ApiError(422, 'not-a-shot', why);
            }
            if (backup && pkg !== there.package) throw new ApiError(422, 'not-a-shot', pkg);
            // the upload's version number (X-M3D-Version), and whether it is a fix: review.js compares it with the site's latest
            studio.setSite(pkg, { taskId, org: group, code: str(code, 100), downloadedAt: new Date().toISOString(), ...(version ? { version } : {}), ...(row && row.state === 'fix' ? { mode: 'fix' } : {}) });
            if (backup) backup.commit();
            backup = null;
            // straight into Studio, editable; a shot Studio cannot use says why instead
            const shot = studio.list().shots.find((x) => x.package === pkg);
            const problem = shot && shot.problem ? shot.problem[lang()] || shot.problem.en : '';
            const out = problem || !open ? null : await openShot(pkg).catch(() => null);
            t.update({ state: 'done', pct: 100, path: file, name: pkg, package: pkg, opened: Boolean(out && !out.askSwitch), text: problem, ...(out && out.askSwitch ? { askSwitch: true, current: out.current } : {}) });
            if (!t.signal.aborted) transferNote(true, T().toStudio, pkg);
            send('studio', { changed: true });
        }).catch((err) => {
            if (backup) {
                try { backup.restore(); } catch (restoreError) { err = restoreError; }
                send('studio', { changed: true });
            }
            const stopped = t.signal.aborted || isStopped(err);
            t.update({ state: stopped ? 'stopped' : 'failed', ...(stopped ? { text: '' } : failed(err)) });
            if (!stopped) transferNote(false, T().toStudioFailed, `${t.info.name}: ${errorText(err)}`);
        }).finally(() => t.done());
        return { id: t.id };
    }

    /**
     * The downloaded ZIP unpacked by Studio's own rules, one unpack at a time, with the shots there just before it (a shot
     * another download brings is not taken for this one). While Studio is open it unpacks jobs/ itself (the app never races
     * it): the ZIP waits there until its shot appears, or Studio is closed and the app unpacks it
     */
    async function intoStudio(file, pkgName, signal) {
        const before = new Set(studio.list().shots.map((x) => x.package));
        const stem = zipStem(file);
        const wants = [pkgName, NAME_RE.test(stem) ? stem : ''].filter(Boolean);
        while (studio.running()) {
            if (signal && signal.aborted) throw new Stopped();
            const now = studio.list();
            const fresh = now.shots.filter((x) => !before.has(x.package) && !x.site);
            if (wants.some((p) => now.shots.some((x) => x.package === p)) || (!wants.length && fresh.length === 1)
                || (!now.zips.includes(path.basename(file)) && fresh.length > 0)) {
                return { file, before, unpacked: { ok: true, errors: [] } };
            }
            await wait(STUDIO_LOOK_MS, signal);
        }
        return studio.exclusive(async () => {
            const unpacked = studio.state().python ? await studio.unpackNow() : { ok: false, en: 'Ybtianke Studio is not installed.', zh: '没有安装 Ybtianke Studio。' };
            return { file, before, unpacked };
        });
    }

    return { toStudio };
}

module.exports = { createToStudio };
