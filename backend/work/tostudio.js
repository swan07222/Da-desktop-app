'use strict';

// A task's shot from the site into Studio (channels work.toStudio and work.toStudioAll): downloaded as a transfer, unpacked by
// Studio's own rules, linked to its task (work/site.json) and opened. A returned shot whose work is here stays where it is and
// gets the reviewer's words (studio/reviewnotes.js); one made elsewhere comes from the site, and takes the old copy's place only
// once it is complete and Studio is closed (studio/repairs.js). workflow.js puts it together

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { stageReplacement, placeRepair, downloadFolder, setZipsAside, repairZip } = require('../studio/repairs');
const { writeReviewNotes } = require('../studio/reviewnotes');
const { isDir } = require('../shared/fsutil');
const { taskPath } = require('../shared/rules');
const { ApiError } = require('../net/api');
const { download, Stopped, isStopped, safeName } = require('../transfers/files');
const { NAME_RE, SHOT_ZIP_RE, isActive, pct, zipStem } = require('../shared/shots');
const { str, said, failed, errorText } = require('../shared/helpers');
const { byCode } = require('../shared/hints');

const STUDIO_LOOK_MS = 2000;
/** How long the site is waited for before the copy here opens as it is */
const ROW_MS = 8000;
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
    // the settings' list of downloads to carry on after a restart (transferflow.js; not in every test)
    const { rememberPending = () => {}, forgetPending = () => {} } = ctx;
    /** Words in the window's language */
    const say = (zh, en) => (lang() === 'zh' ? zh : en);
    /** A website task brings its video only: the Blender file it is begun from is added on this PC (studio.addBlend) */
    const needsBlend = () => say('这个任务只带了原片。请添加起始 Blender 文件，再在 Studio 里打开。', 'This task came with its video only. Add the Blender file you start from, then open it in Studio.');
    /** Windows would not move a file: words for it, never the bare path */
    const inUse = (err) => (['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(err && err.code)
        ? said(409, 'studio-open', '这个镜头的文件正被别的程序使用。请关闭 Ybtianke Studio 和打开的文件夹，再试一次。',
            'Another program is using this shot\'s files. Close Ybtianke Studio and any open folder of the shot, then try again.') : err);
    /** The transfer already bringing this task's shot into Studio, if one is */
    const comingFor = (taskId) => [...transferList.values()].find((x) => x.info.taskId === taskId && x.info.kind === 'down' && x.info.studio && isActive(x.info.state));

    /**
     * A shot into Studio from the website (see 'work.toStudio'); open: open it in Studio once it is there; take: the person pressed
     * "Take" (a download takes a free task by itself; one whose shot is here already is taken first). Returns the transfer's id at once
     */
    async function toStudio(taskId, name, code, { open = true, take = false } = {}) {
        const session = api.sessionSignal();
        const group = org();
        const base = taskPath(group, taskId);
        await studio.setup().catch(() => {});
        session.throwIfAborted();
        let there = studio.list().shots.find((x) => x.site && x.site.taskId === taskId && (!x.site.org || x.site.org === group)) || null;
        const quick = async (pkg, extra = {}) => {
            const t = transferStart('down', pkg, { taskId, studio: true });
            const bare = studio.list().shots.some((x) => x.package === pkg && x.lacks === 'blend');
            const out = open && !bare ? await openShot(pkg).catch(() => null) : null;
            t.update({ state: 'done', pct: 100, name: pkg, package: pkg, already: true, ...(bare ? { text: needsBlend() } : {}), opened: Boolean(out && !out.askSwitch), ...(out && out.askSwitch ? { askSwitch: true, current: out.current } : {}), ...extra });
            return { id: t.id };
        };
        // one download per task at a time: a second click (row, detail, "all") follows the one already running
        const going = comingFor(taskId);
        if (going) return { id: going.info.id };
        // what the site says of it now; no answer: a copy that is here opens as it is, unless the task is to be taken: that needs the site
        let row = null;
        try { row = await api.get(`${base}/row`, there ? { timeoutMs: ROW_MS } : {}) || null; } catch (err) {
            if (there && take) throw err;
            row = null;
        }
        session.throwIfAborted();
        const returned = Boolean(row && row.state === 'fix');
        const pkgName = row && typeof row.pkg === 'string' && NAME_RE.test(row.pkg) ? row.pkg : '';
        // the same shot already in Studio from offline work (a USB stick, a ZIP): linked to the task, never downloaded twice
        const extra = {};
        if (!there && pkgName) {
            const offline = studio.list().shots.find((x) => x.package === pkgName && !x.site);
            if (offline) {
                studio.setSite(pkgName, { taskId, org: group, code: str(code, 100) || String(row.code || ''), downloadedAt: '', linkedAt: new Date().toISOString() });
                send('studio', { changed: true });
                extra.linked = true;
                there = { ...offline, site: studio.siteOf(pkgName) };
            }
        }
        // someone else was quicker: the copy here must not open as if the task were this person's now (one that is not here is asked for
        // below, and the site says so itself)
        if (there && take && row && row.claim === 'other') {
            const who = String(row.claimName || '').slice(0, 60);
            throw said(409, 'not-yours', `${who ? `${who} ` : '别人'}刚刚领取了这个任务。你的副本保留在 Studio 里。`, `${who || 'Someone else'} took this task just now. Your copy stays in Studio.`);
        }
        if (there && take && row && row.claim === 'none') {
            const taken = await api.form(`${base}/claim`, new URLSearchParams({ action: 'take' }));
            session.throwIfAborted();
            // (the site's own words, in the person's language)
            if (!taken.ok) throw said(409, 'not-taken', taken.message || '没能领取这个任务。请刷新后再试。', taken.message || 'The task could not be taken. Refresh and try again.');
        }
        // (a copy without its video, which nobody has worked on, is no shot: it is fetched again)
        if (there && !returned && there.lacks !== 'video') return quick(there.package, extra);
        const known = Boolean(there && madeFrom(there, row));
        const can = known ? {} : await mayDownload(base);
        session.throwIfAborted();
        // a returned task: the work it was made from stays, with the reviewer's words beside it, also when it is open in Studio
        if (there && (known || sameUpload(there, row, can))) {
            const told = await readyToFix(there.package, row, base, session);
            return quick(there.package, { ...extra, ...(told ? { notes: true } : {}) });
        }
        // what came back was made elsewhere (another PC, the team leader's own fix), or the copy here is an older one: that copy is
        // kept aside in previous-shots/ and the returned upload is fetched
        if (there) {
            const now = studio.running() ? studio.readNow() : null;
            if (now && now.package === there.package) {
                throw said(409, 'studio-open', '请先关闭 Ybtianke Studio：这个镜头被退回修改，需要下载新的副本。',
                    'Close Ybtianke Studio first: this shot came back to fix and a new copy is needed.');
            }
        }
        const jobsDir = path.join(studioRoot, 'jobs');
        // (another click may have started it while the site was asked)
        const started = comingFor(taskId);
        if (started) return { id: started.info.id };
        // one waiting for review: my own upload (…/result, which claims nothing: …/download would bring the starter ZIP again)
        const waits = Boolean(row && row.state === 'review');
        const own = returned || waits;
        const about = Number(can.size) || 0;
        // the name Studio expects: <shot>.zip, or <shot>-repair.zip for a fix (the site's row says which)
        const zipName = row && typeof row.zip === 'string' && SHOT_ZIP_RE.test(row.zip) ? row.zip : '';
        // tried again: the whole way from the top (the shot may be in Studio by now, or the task returned meanwhile)
        const again = () => { sameGroup(group); return toStudio(taskId, name, code, { open, take }); };
        const key = crypto.randomBytes(6).toString('hex');
        const t = transferStart('down', zipName || safeName(str(name, 200), `${taskId}.zip`), { taskId, studio: true, pendingKey: key }, again);
        // cut off by quitting: it goes on at the next sign-in (resumeToStudio)
        rememberPending(key, { studio: true, taskId, group, name: str(name, 200), code: str(code, 100) });
        // Studio tells a repair by its ZIP's name alone, so a repair comes into a fresh folder of its own (no file of an earlier
        // try can change its name to "(1)") and goes into jobs/ under exactly <shot>-repair.zip
        const repairOf = there ? there.package : own && pkgName && zipName === repairZip(pkgName) ? pkgName : '';
        let fresh = null;
        let placed = ''; // the ZIP this download put into jobs/
        let version = '';
        let backup = null;
        let full = false; // the disk had no room for the shot
        let receivedName = zipName;
        const fetchTo = (p, signal) => download(api, {
            path: p, dir: fresh ? fresh.dir : jobsDir, name: receivedName, onName: n => { receivedName = n; t.update({ name: n }); }, fallbackName: safeName(str(name, 200), `${taskId}.zip`), signal,
            onVersion: (v) => { version = v; },
            // (a ZIP the site makes as it sends it has no length: what can-download.json said of its clip stands in)
            onProgress: (received, total) => t.update({ received, total: total || about, pct: pct(received, total || about), state: 'running', text: '' }),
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
            // …/download is always the right ZIP: a returned task's upload, the clip in the layout Studio reads, or the stored pack of a
            // task without a clip. (…/package has the clip under the client's own folder name, which is no shot to Studio)
            if (!waits) return fetchTo(`${base}/download`, signal);
            return fetchTo(`${base}/result`, signal).catch((e) => {
                if (e instanceof ApiError && e.status === 404) return fetchTo(`${base}/download`, signal);
                throw e;
            });
        }).then((file) => {
            // all here: the next transfer may start, however long this one waits for Studio to close
            t.done();
            if (!repairOf) placed = file;
            t.signal.throwIfAborted();
            t.update({ state: 'running', speed: 0, secondsLeft: null, text: '' });
            if (there) return replaceShot(there.package, file, returned ? repairZip(there.package) : `${there.package}.zip`, (b) => { backup = b; }, waiting, t.signal);
            if (repairOf) { placed = placeRepair(studioRoot, repairOf, file); file = placed; }
            return intoStudio(file, pkgName, t.signal, waiting);
        }).then(async ({ file, before, unpacked }) => {
            t.signal.throwIfAborted();
            const pkg = unpackedShot(file, before, unpacked, studio.list().shots);
            if (!pkg) {
                full = [unpacked, ...(unpacked.errors || [])].some((e) => e && e.code === 'disk-full');
                if (full) throw said(507, 'disk-full', '磁盘空间不够，镜头没有放进 Studio。清理出空间后再试。', 'The disk is full, so the shot could not go into Studio. Free some space, then try again.');
                const why = (l) => (unpacked.ok ? unpacked.errors || [] : [unpacked]).map((e) => e[l] || e.en).filter(Boolean).join(' ');
                throw said(422, 'not-a-shot', `这个 ZIP 里没有可用的镜头。${why('zh')}`, `This ZIP holds no shot that can be used. ${why('en')}`.trim());
            }
            if (backup && pkg !== there.package) {
                throw said(422, 'not-a-shot', `下载的 ZIP 是另一个镜头（${pkg}）。你原来的副本没有改动。`, `The ZIP that came is another shot (${pkg}). Your copy is as it was.`);
            }
            // a returned shot Studio does not see as one to fix would be sent back as a first version
            if (returned && !studio.list().shots.some((x) => x.package === pkg && x.fix)) {
                throw said(422, 'not-a-shot', '下载的 ZIP 没有被 Studio 认作修改包，所以没有使用。请联系组长。',
                    'Studio did not take the ZIP as a shot to fix, so it was not used. Ask your team leader.');
            }
            t.signal.throwIfAborted();
            const old = backup ? backup.backup : '';
            // the upload's version number (X-M3D-Version), and whether it is a fix: review.js compares it with the site's latest
            studio.setSite(pkg, { taskId, org: group, code: str(code, 100), downloadedAt: new Date().toISOString(), ...(version ? { version } : {}), ...(returned ? { mode: 'fix' } : {}) });
            if (backup) backup.commit();
            backup = null;
            // (the shot is here: words that could not be fetched now come at the next opening)
            if (returned) await readyToFix(pkg, row, base, t.signal).catch(() => {});
            t.signal.throwIfAborted();
            // the work begun on the old copy is never moved without a word: where it is
            const keptWork = old && fs.existsSync(path.join(old, 'work', `${pkg}.blend`))
                ? say(`你原来的副本和其中的工作保留在：${old}`, `Your earlier copy, with the work in it, is kept in: ${old}`) : '';
            // straight into Studio, editable; a shot Studio cannot use says why instead
            const shot = studio.list().shots.find((x) => x.package === pkg);
            const problem = !shot || !shot.problem ? '' : shot.lacks === 'blend' ? needsBlend() : shot.problem[lang()] || shot.problem.en;
            const out = problem || !open ? null : await openShot(pkg).catch(() => null);
            forgetPending(key);
            t.update({ state: 'done', pct: 100, path: file, name: pkg, package: pkg, opened: Boolean(out && !out.askSwitch), text: [problem, keptWork].filter(Boolean).join(' '), ...(keptWork ? { setAside: old } : {}), ...(out && out.askSwitch ? { askSwitch: true, current: out.current } : {}) });
            if (!t.signal.aborted) transferNote(true, T().toStudio, keptWork ? `${pkg}: ${keptWork}` : pkg);
            send('studio', { changed: true });
        }).catch((err) => {
            if (backup) {
                // what is in jobs/ now came out of this ZIP a moment ago (with Studio open it may be in use: then it stays)
                try { backup.restore({ made: !studio.running() }); } catch (_) { /* looked at below */ }
                // the disk is full: the ZIP can be fetched again, and would only take the room
                if (full) fs.rmSync(`${backup.backup}.failed.zip`, { force: true, maxRetries: 3 });
                if (fs.existsSync(backup.backup)) {
                    err = said(409, 'studio-open', `没能把你原来的副本放回去。它保留在：${backup.backup}`, `Your earlier copy could not be put back. It is kept in: ${backup.backup}`);
                }
                send('studio', { changed: true });
            }
            err = inUse(err);
            const stopped = t.signal.aborted || isStopped(err);
            // stopped while its ZIP waited in jobs/ (Studio would still unpack it at its next start, linked to no task), or no room for it
            if ((stopped || full) && placed && studio.list().zips.includes(path.basename(placed))) fs.rmSync(placed, { force: true, maxRetries: 3 });
            // ended by the person or for good; cut off by signing out or the network, it goes on at the next sign-in
            if (!session.aborted && !(err instanceof ApiError && err.status === 0 && !stopped)) forgetPending(key);
            t.update({ state: stopped ? 'stopped' : 'failed', ...(stopped ? { text: '' } : failed(err)) });
            if (!stopped) transferNote(false, T().toStudioFailed, `${t.info.name}: ${errorText(err, lang())}`);
        }).catch(() => { /* recorded on the transfer above */ }).finally(() => {
            if (fresh) fresh.remove();
            t.done();
        });
        return { id: t.id };
    }

    /** Was the returned upload made from the copy here, by the ZIP's own SHA-256? */
    function madeFrom(there, row) {
        const sha = row && row.sub && row.sub.sha;
        const { returned = null } = studio.siteOf(there.package) || {};
        return Boolean(sha && ((returned && returned.sha === sha) || studio.madeHere(there.package, sha)));
    }
    /** Was the copy here fetched from that upload before? By the site's number of it (can: can-download.json) */
    function sameUpload(there, row, can) {
        const site = studio.siteOf(there.package) || {};
        if (row.sub && row.sub.sha && can.version && site.version) return String(can.version) === String(site.version);
        // not known (a repair from a USB stick, a copy of an earlier app, a site that does not say): a copy to fix is taken as this one
        return !there.problem && (there.fix || site.mode === 'fix');
    }
    /**
     * The shot made ready to fix: its review folder (Studio's sign of a repair) with what the reviewer wrote and marked. Written once per
     * return, again when the reviewer changed it or a picture was missing → true when Studio has new words to show
     */
    async function readyToFix(pkg, row, base, signal) {
        const folder = path.join(studioRoot, 'jobs', pkg);
        const have = (studio.siteOf(pkg) || {}).returned || {};
        const review = row.review || null;
        const now = { sha: String((row.sub && row.sub.sha) || ''), at: String((review && review.at) || ''), pictures: ((review && review.marks) || []).length };
        if (isDir(path.join(folder, 'review')) && have.sha === now.sha && have.at === now.at && have.pictures === now.pictures) return false;
        const pictures = await writeReviewNotes({ api, base, folder, review, lang: lang(), keep: have.sha !== now.sha, signal });
        studio.updateSite(pkg, { mode: 'fix', returned: { ...now, pictures } });
        send('studio', { changed: true });
        return Boolean(review);
    }
    /** A download into Studio cut off last time (quit, crash, signed out): on again, when the task is still this person's */
    async function resumeToStudio(entry, key) {
        try {
            if (org() !== entry.group) return;
            const row = await api.get(`${taskPath(entry.group, entry.taskId)}/row`);
            forgetPending(key);
            // (downloading takes a free task: never by itself)
            if (row && row.claim === 'mine') await toStudio(entry.taskId, entry.name, entry.code, { open: false });
        } catch (err) {
            if (!(err instanceof ApiError && err.status === 0)) forgetPending(key);
        }
    }

    /**
     * The repair takes the old copy's place, once Studio is closed: until then the old copy stays where Studio may have it
     * open. Moved and unpacked in one go, so the shot is never missing for longer than that. staged(backup): the old copy is
     * aside now, for the caller to put back when something goes wrong
     */
    async function replaceShot(pkg, file, name, staged, waiting, signal) {
        for (;;) {
            if (studio.running()) waiting();
            while (studio.running()) {
                if (signal.aborted) throw new Stopped();
                await wait(STUDIO_LOOK_MS, signal);
            }
            const out = await studio.exclusive(async () => {
                if (signal.aborted) throw new Stopped();
                if (studio.running()) return null;
                if (!studio.state().python) throw new ApiError(409, 'no-studio');
                const before = new Set(studio.list().shots.map((x) => x.package));
                const backup = stageReplacement(studioRoot, pkg, file, name);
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
            const unpacked = studio.state().python ? await studio.unpackNow() : { ok: false, ...byCode('no-studio') };
            return { file, before, unpacked };
        });
    }

    return { toStudio, resumeToStudio };
}

module.exports = { createToStudio };
