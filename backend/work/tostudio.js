'use strict';

// A task's shot from the site into Studio (channels work.toStudio and work.toStudioAll): downloaded as a transfer, unpacked by
// Studio's own rules, linked to its task (work/site.json) and opened. A shot returned for fixing replaces the old copy only
// once the new one is complete and Studio is closed (studio/repairs.js). workflow.js puts it together

const fs = require('fs');
const path = require('path');
const { stageReplacement, placeRepair, downloadFolder, setZipsAside, repairZip } = require('../studio/repairs');
const { taskPath } = require('../shared/rules');
const { ApiError } = require('../net/api');
const { download, Stopped, isStopped, safeName } = require('../transfers/files');
const { NAME_RE, SHOT_ZIP_RE, isActive, pct, zipStem } = require('../shared/shots');
const { str, said, failed, errorText } = require('../shared/helpers');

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
    /** Words in the window's language, and an error with them (said: what a transfer shows) */
    const say = (zh, en) => (lang() === 'zh' ? zh : en);
    const sorry = (status, code, zh, en) => Object.assign(said(status, code, zh, en), { said: say(zh, en) });
    /** Windows would not move a file: words for it, never the bare path */
    const inUse = (err) => (['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(err && err.code)
        ? sorry(409, 'studio-open', '这个镜头的文件正被别的程序使用。请关闭 Ybtianke Studio 和打开的文件夹，再试一次。',
            'Another program is using this shot\'s files. Close Ybtianke Studio and any open folder of the shot, then try again.') : err);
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
        if (there) {
            const now = studio.running() ? studio.readNow() : null;
            if (now && now.package === there.package) {
                throw sorry(409, 'studio-open', '请先关闭 Ybtianke Studio：这个镜头被退回修改，需要下载新的副本。',
                    'Close Ybtianke Studio first: this shot came back to fix and a new copy is needed.');
            }
            // the repair itself, which an earlier version of the app brought as "x-repair (1).zip": Studio did not see a
            // repair in that name. Only Studio's sign of one (the review folder) is missing; the work done in it stays
            if (there.site.mode === 'fix' && !there.problem) {
                fs.mkdirSync(path.join(studioRoot, 'jobs', there.package, 'review'), { recursive: true });
                send('studio', { changed: true });
                return quick(there.package);
            }
        }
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
        // (another click may have started it while the site was asked)
        const started = comingFor(taskId);
        if (started) return { id: started.info.id };
        const own = Boolean(row && (row.state === 'fix' || row.state === 'review'));
        // the name Studio expects: <shot>.zip, or <shot>-repair.zip for a fix (the site's row says which)
        const zipName = row && typeof row.zip === 'string' && SHOT_ZIP_RE.test(row.zip) ? row.zip : '';
        // tried again: the whole way from the top (the shot may be in Studio by now, or the task returned meanwhile)
        const again = () => { sameGroup(group); return toStudio(taskId, name, code, { open }); };
        const t = transferStart('down', zipName || safeName(str(name, 200), `${taskId}.zip`), { taskId, studio: true }, again);
        // Studio tells a repair by its ZIP's name alone, so a repair comes into a fresh folder of its own (no file of an earlier
        // try can change its name to "(1)") and goes into jobs/ under exactly <shot>-repair.zip
        const repairOf = there ? there.package : own && pkgName && zipName === repairZip(pkgName) ? pkgName : '';
        let fresh = null;
        let placed = ''; // the ZIP this download put into jobs/
        let version = '';
        let backup = null;
        let receivedName = zipName;
        const fetchTo = (p, signal) => download(api, {
            path: p, dir: fresh ? fresh.dir : jobsDir, name: receivedName, onName: n => { receivedName = n; t.update({ name: n }); }, fallbackName: safeName(str(name, 200), `${taskId}.zip`), signal,
            onVersion: (v) => { version = v; },
            onProgress: (received, total) => t.update({ received, total, pct: pct(received, total), state: 'running', text: '' }),
            onRetry: (seconds) => t.update({ state: 'retry', text: String(seconds), resumes: true })
        });
        const waiting = () => t.update({
            state: 'running', speed: 0, secondsLeft: null,
            text: say('已下载。关闭 Ybtianke Studio 后会放进去。', 'Downloaded. It goes in once Ybtianke Studio is closed.')
        });
        t.run((signal) => {
            if (repairOf) fresh ||= downloadFolder(studioRoot);
            else {
                fs.mkdirSync(jobsDir, { recursive: true });
                // the same ZIP of an earlier try that made no shot: it would turn this one into "x (1).zip"
                if (zipName && fs.existsSync(path.join(jobsDir, zipName))) {
                    try { setZipsAside(studioRoot, zipStem(zipName), [zipName]); } catch (_) { /* in use: this one gets another name */ }
                }
            }
            return own ? fetchTo(`${base}/download`, signal) : fetchTo(`${base}/package`, signal).catch((e) => {
                if (e instanceof ApiError && e.status === 404) return fetchTo(`${base}/download`, signal);
                throw e;
            });
        }).then((file) => {
            // all here: the next transfer may start, however long this one waits for Studio to close
            t.done();
            if (!repairOf) placed = file;
            t.signal.throwIfAborted();
            t.update({ state: 'running', speed: 0, secondsLeft: null, text: '' });
            if (there) return replaceShot(there.package, file, (b) => { backup = b; }, waiting, t.signal);
            if (repairOf) { placed = placeRepair(studioRoot, repairOf, file); file = placed; }
            return intoStudio(file, pkgName, t.signal, waiting);
        }).then(async ({ file, before, unpacked }) => {
            t.signal.throwIfAborted();
            const pkg = unpackedShot(file, before, unpacked, studio.list().shots);
            if (!pkg) {
                const why = !unpacked.ok ? unpacked[lang()] || unpacked.en : (unpacked.errors || []).map((e) => e[lang()] || e.en).join(' ') || 'no shot in the ZIP';
                throw sorry(422, 'not-a-shot', `这个 ZIP 里没有可用的镜头。${why}`, `This ZIP holds no shot that can be used. ${why}`);
            }
            if (backup && pkg !== there.package) {
                throw sorry(422, 'not-a-shot', `下载的 ZIP 是另一个镜头（${pkg}）。你原来的副本没有改动。`, `The ZIP that came is another shot (${pkg}). Your copy is as it was.`);
            }
            // a returned shot Studio does not see as one to fix would be sent back as a first version
            if (row && row.state === 'fix' && !studio.list().shots.some((x) => x.package === pkg && x.fix)) {
                throw sorry(422, 'not-a-shot', '下载的 ZIP 没有被 Studio 认作修改包，所以没有使用。请联系组长。',
                    'Studio did not take the ZIP as a shot to fix, so it was not used. Ask your team leader.');
            }
            t.signal.throwIfAborted();
            const old = backup ? backup.backup : '';
            // the upload's version number (X-M3D-Version), and whether it is a fix: review.js compares it with the site's latest
            studio.setSite(pkg, { taskId, org: group, code: str(code, 100), downloadedAt: new Date().toISOString(), ...(version ? { version } : {}), ...(row && row.state === 'fix' ? { mode: 'fix' } : {}) });
            if (backup) backup.commit();
            backup = null;
            // the work begun on the old copy is never moved without a word: where it is
            const keptWork = old && fs.existsSync(path.join(old, 'work', `${pkg}.blend`))
                ? say(`你原来的副本和其中的工作保留在：${old}`, `Your earlier copy, with the work in it, is kept in: ${old}`) : '';
            // straight into Studio, editable; a shot Studio cannot use says why instead
            const shot = studio.list().shots.find((x) => x.package === pkg);
            const problem = shot && shot.problem ? shot.problem[lang()] || shot.problem.en : '';
            const out = problem || !open ? null : await openShot(pkg).catch(() => null);
            t.update({ state: 'done', pct: 100, path: file, name: pkg, package: pkg, opened: Boolean(out && !out.askSwitch), text: [problem, keptWork].filter(Boolean).join(' '), ...(keptWork ? { setAside: old } : {}), ...(out && out.askSwitch ? { askSwitch: true, current: out.current } : {}) });
            if (!t.signal.aborted) transferNote(true, T().toStudio, keptWork ? `${pkg}: ${keptWork}` : pkg);
            send('studio', { changed: true });
        }).catch((err) => {
            if (backup) {
                // what is in jobs/ now came out of this ZIP a moment ago (with Studio open it may be in use: then it stays)
                try { backup.restore({ made: !studio.running() }); } catch (_) { /* looked at below */ }
                if (fs.existsSync(backup.backup)) {
                    err = sorry(409, 'studio-open', `没能把你原来的副本放回去。它保留在：${backup.backup}`, `Your earlier copy could not be put back. It is kept in: ${backup.backup}`);
                }
                send('studio', { changed: true });
            }
            err = inUse(err);
            const stopped = t.signal.aborted || isStopped(err);
            // stopped while its ZIP waited in jobs/: Studio would still unpack it at its next start, linked to no task
            if (stopped && placed && studio.list().zips.includes(path.basename(placed))) fs.rmSync(placed, { force: true, maxRetries: 3 });
            t.update({ state: stopped ? 'stopped' : 'failed', ...(stopped ? { text: '' } : failed(err)) });
            if (!stopped) transferNote(false, T().toStudioFailed, `${t.info.name}: ${errorText(err)}`);
        }).catch(() => { /* recorded on the transfer above */ }).finally(() => {
            if (fresh) fresh.remove();
            t.done();
        });
        return { id: t.id };
    }

    /**
     * The repair takes the old copy's place, once Studio is closed: until then the old copy stays where Studio may have it
     * open. Moved and unpacked in one go, so the shot is never missing for longer than that. staged(backup): the old copy is
     * aside now, for the caller to put back when something goes wrong
     */
    async function replaceShot(pkg, file, staged, waiting, signal) {
        for (;;) {
            if (studio.running()) waiting();
            while (studio.running()) {
                if (signal.aborted) throw new Stopped();
                await wait(STUDIO_LOOK_MS, signal);
            }
            const out = await studio.exclusive(async () => {
                if (signal.aborted) throw new Stopped();
                if (studio.running()) return null;
                if (!studio.state().python) throw sorry(409, 'no-studio', '没有安装 Ybtianke Studio。', 'Ybtianke Studio is not installed.');
                const before = new Set(studio.list().shots.map((x) => x.package));
                const backup = stageReplacement(studioRoot, pkg, file, repairZip(pkg));
                staged(backup);
                send('studio', { changed: true });
                const unpacked = await studio.unpackNow();
                // Studio was opened just now and unpacks the ZIP itself, in its own time
                return { file: backup.target, before, unpacked, late: unpacked.code === 'studio-open' };
            });
            if (out && out.late) return intoStudio(out.file, pkg, signal, waiting);
            if (out) return out;
        }
    }

    /**
     * The downloaded ZIP unpacked by Studio's own rules, one unpack at a time, with the shots there just before it (a shot
     * another download brings is not taken for this one). While Studio is open it unpacks jobs/ itself (the app never races
     * it): the ZIP waits there until its shot appears, or Studio is closed and the app unpacks it
     */
    async function intoStudio(file, pkgName, signal, waiting = () => {}) {
        const before = new Set(studio.list().shots.map((x) => x.package));
        const stem = zipStem(file);
        const wants = [pkgName, NAME_RE.test(stem) ? stem : ''].filter(Boolean);
        if (studio.running()) waiting();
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
