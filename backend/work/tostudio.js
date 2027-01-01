'use strict';

// A task's shot from the site into Studio (channels work.toStudio and work.toStudioAll): downloaded as a transfer, unpacked by
// Studio's own rules, linked to its task (work/site.json) and opened. A returned shot whose work is here stays where it is and
// gets the reviewer's words (studio/reviewnotes.js); one made elsewhere comes from the site, and takes the old copy's place only
// once it is complete and Studio is closed (studio/repairs.js). workflow.js puts it together

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { placeRepair, downloadFolder, setZipsAside, repairZip } = require('../studio/repairs');
const { writeReviewNotes } = require('../studio/reviewnotes');
const { isDir } = require('../shared/fsutil');
const { taskPath } = require('../shared/rules');
const { ApiError } = require('../net/api');
const { download, isStopped, safeName } = require('../transfers/files');
const { NAME_RE, SHOT_ZIP_RE, pct, zipStem } = require('../shared/shots');
const { str, said, failed, errorText } = require('../shared/helpers');
const { createPlacing, unpackedShot } = require('./placing');

/** How long the site is waited for before the copy here opens as it is */
const ROW_MS = 8000;

/** org(), sameGroup(group), mayDownload(base): workflow.js's checks */
function createToStudio(ctx, { org, sameGroup, mayDownload }) {
    const { api, studio, studioRoot, send, lang, T, openShot, transferList, transferStart, transferNote } = ctx;
    // the settings' list of downloads to carry on after a restart (transferflow.js; not in every test)
    const { rememberPending = () => {}, forgetPending = () => {} } = ctx;
    const { replaceShot, intoStudio } = createPlacing({ studio, studioRoot, send });
    /** Words in the window's language */
    const say = (zh, en) => (lang() === 'zh' ? zh : en);
    /** A website task brings its video only: the Blender file it is begun from is added on this PC (studio.addBlend) */
    const needsBlend = () => say('这个任务只带了原片。请添加起始 Blender 文件，再在 Studio 里打开。', 'This task came with its video only. Add the Blender file you start from, then open it in Studio.');
    /** Windows would not move a file: words for it, never the bare path */
    const inUse = (err) => (['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(err && err.code)
        ? said(409, 'studio-open', '这个镜头的文件正被别的程序使用。请关闭 Ybtianke Studio 和打开的文件夹，再试一次。',
            'Another program is using this shot\'s files. Close Ybtianke Studio and any open folder of the shot, then try again.') : err);
    /** The transfer already bringing this task's shot into Studio, if one is */
    const comingFor = (taskId) => transferList.going((x) => x.taskId === taskId && x.kind === 'down' && x.studio);

    /**
     * A shot into Studio from the website (see 'work.toStudio'); open: open it in Studio once it is there; take: the person pressed
     * "Take" (a download takes a free task by itself; one whose shot is here already is taken first). Returns the transfer's id at once
     */
    async function toStudio(taskId, name, code, { open = true, take = false } = {}) {
        const session = api.sessionSignal();
        const group = org();
        const base = taskPath(group, taskId);
        const job = { taskId, name, code, open, take, session, group, base };
        await studio.setup().catch(() => {});
        session.throwIfAborted();
        let there = studio.list().shots.find((x) => x.site && x.site.taskId === taskId && (!x.site.org || x.site.org === group)) || null;
        // one download per task at a time: a second click (row, detail, "all") follows the one already running
        const going = comingFor(taskId);
        if (going) return { id: going.info.id };
        const row = await askRow(job, there);
        session.throwIfAborted();
        const returned = Boolean(row && row.state === 'fix');
        const pkgName = row && typeof row.pkg === 'string' && NAME_RE.test(row.pkg) ? row.pkg : '';
        const extra = {};
        if (!there && pkgName) {
            there = linkOffline(job, pkgName, row);
            if (there) extra.linked = true;
        }
        // (nothing is waited for when it is this person's already: of two clicks at once the first goes on, with the copy it linked)
        if (there && take && row && (row.claim === 'other' || row.claim === 'none')) await takeFirst(job, row);
        // (a copy without its video, which nobody has worked on, is no shot: it is fetched again)
        if (there && !returned && there.lacks !== 'video') return openHere(job, there.package, extra);
        const known = Boolean(there && madeFrom(there, row));
        const can = known ? {} : await mayDownload(base);
        session.throwIfAborted();
        // a returned task: the work it was made from stays, with the reviewer's words beside it, also when it is open in Studio
        if (there && (known || sameUpload(there, row, can))) {
            const told = await readyToFix(there.package, row, base, session);
            return openHere(job, there.package, { ...extra, ...(told ? { notes: true } : {}) });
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
        // (another click may have started it while the site was asked)
        const started = comingFor(taskId);
        if (started) return { id: started.info.id };
        return fetchShot(job, { there, row, returned, pkgName, about: Number(can.size) || 0 });
    }

    // ---------- Before a download: what the site says, and the copy that is here ----------

    /** What the site says of the task now; no answer (null): a copy that is here opens as it is, unless the task is to be taken: that needs the site */
    async function askRow({ base, take }, there) {
        try { return await api.get(`${base}/row`, there ? { timeoutMs: ROW_MS } : {}) || null; } catch (err) {
            if (there && take) throw err;
            return null;
        }
    }
    /** The same shot already in Studio from offline work (a USB stick, a ZIP): linked to the task, never downloaded twice; null: there is none */
    function linkOffline({ taskId, group, code }, pkgName, row) {
        const offline = studio.list().shots.find((x) => x.package === pkgName && !x.site);
        if (!offline) return null;
        studio.setSite(pkgName, { taskId, org: group, code: str(code, 100) || String(row.code || ''), downloadedAt: '', linkedAt: new Date().toISOString() });
        send('studio', { changed: true });
        return { ...offline, site: studio.siteOf(pkgName) };
    }
    /** "Take", with the shot here already and the task not this person's: it is taken before its copy opens */
    async function takeFirst({ base, session }, row) {
        // someone else was quicker: the copy here must not open as if the task were this person's now (one that is not here is asked for
        // by the download, and the site says so itself)
        if (row.claim === 'other') {
            const who = String(row.claimName || '').slice(0, 60);
            throw said(409, 'not-yours', `${who ? `${who} ` : '别人'}刚刚领取了这个任务。你的副本保留在 Studio 里。`, `${who || 'Someone else'} took this task just now. Your copy stays in Studio.`);
        }
        const taken = await api.form(`${base}/claim`, new URLSearchParams({ action: 'take' }));
        session.throwIfAborted();
        // (the site's own words, in the person's language)
        if (!taken.ok) throw said(409, 'not-taken', taken.message || '没能领取这个任务。请刷新后再试。', taken.message || 'The task could not be taken. Refresh and try again.');
    }
    /** The copy that is here is opened: a transfer that is done at once */
    async function openHere({ taskId, open }, pkg, extra) {
        const t = transferStart('down', pkg, { taskId, studio: true });
        const bare = studio.list().shots.some((x) => x.package === pkg && x.lacks === 'blend');
        const out = open && !bare ? await openShot(pkg).catch(() => null) : null;
        t.update({ state: 'done', pct: 100, name: pkg, package: pkg, already: true, ...(bare ? { text: needsBlend() } : {}), ...openedAs(out), ...extra });
        return { id: t.id };
    }
    /** How the opening went, for the window. out: openShot's answer; null when it was not opened */
    const openedAs = (out) => ({ opened: Boolean(out && !out.askSwitch), ...(out && out.askSwitch ? { askSwitch: true, current: out.current } : {}) });

    // ---------- The download, one step after the other ----------

    /**
     * The task's ZIP fetched, put into Studio and opened, as a transfer → its { id } at once. there: the older copy here that it
     * replaces, or null; about: the size the site says
     */
    function fetchShot(job, { there, row, returned, pkgName, about }) {
        const { taskId, name, code, open, take, group } = job;
        // one waiting for review: my own upload (…/result, which claims nothing: …/download would bring the starter ZIP again)
        const waits = Boolean(row && row.state === 'review');
        // the name Studio expects: <shot>.zip, or <shot>-repair.zip for a fix (the site's row says which)
        const zipName = row && typeof row.zip === 'string' && SHOT_ZIP_RE.test(row.zip) ? row.zip : '';
        // tried again: the whole way from the top (the shot may be in Studio by now, or the task returned meanwhile)
        const again = () => { sameGroup(group); return toStudio(taskId, name, code, { open, take }); };
        const key = crypto.randomBytes(6).toString('hex');
        const t = transferStart('down', zipName || safeName(str(name, 200), `${taskId}.zip`), { taskId, studio: true, pendingKey: key }, again);
        // cut off by quitting: it goes on at the next sign-in (resumeToStudio)
        rememberPending(key, { studio: true, taskId, group, name: str(name, 200), code: str(code, 100) });
        const get = {
            ...job, there, row, returned, waits, pkgName, zipName, about, key, t,
            // Studio tells a repair by its ZIP's name alone, so a repair comes into a fresh folder of its own (no file of an earlier
            // try can change its name to "(1)") and goes into jobs/ under exactly <shot>-repair.zip
            repairOf: there ? there.package : (returned || waits) && pkgName && zipName === repairZip(pkgName) ? pkgName : '',
            // what the steps note, for the ones after them and for giveBack
            fresh: /** @type {ReturnType<typeof downloadFolder> | null} */ (null),
            receivedName: zipName,
            version: '',
            placed: '', // the ZIP this download put into jobs/
            backup: /** @type {any} */ (null), // the old copy, aside until the new one is known to be good
            full: false // the disk had no room for the shot
        };
        t.run((signal) => fetchZip(get, signal))
            .then((file) => place(get, file))
            .then((came) => finish(get, came))
            .catch((err) => giveBack(get, err))
            .catch(() => { /* recorded on the transfer above */ }).finally(() => {
                if (get.fresh) get.fresh.remove();
                t.done();
            });
        return { id: t.id };
    }

    /** The ZIP from the site → its file */
    function fetchZip(get, signal) {
        const { t, base, zipName } = get;
        const jobsDir = path.join(studioRoot, 'jobs');
        if (get.repairOf) get.fresh ||= downloadFolder(studioRoot);
        else {
            fs.mkdirSync(jobsDir, { recursive: true });
            // the same ZIP of an earlier try that made no shot: it would turn this one into "x (1).zip"
            if (zipName && fs.existsSync(path.join(jobsDir, zipName))) {
                try { setZipsAside(studioRoot, zipStem(zipName), [zipName]); } catch (_) { /* in use: this one gets another name */ }
            }
        }
        const from = (urlPath) => download(api, {
            path: urlPath, dir: get.fresh ? get.fresh.dir : jobsDir, name: get.receivedName, onName: (n) => { get.receivedName = n; t.update({ name: n }); },
            fallbackName: safeName(str(get.name, 200), `${get.taskId}.zip`), signal,
            // into Studio's own folders, unpacked by Studio: not a file the person opens (download.js mark)
            mark: false,
            onVersion: (v) => { get.version = v; },
            // (a ZIP the site makes as it sends it has no length: what can-download.json said of its clip stands in)
            onProgress: (received, total) => t.update({ received, total: total || get.about, pct: pct(received, total || get.about), state: 'running', text: '' }),
            onRetry: (seconds) => t.update({ state: 'retry', text: String(seconds), resumes: true })
        });
        // …/download is always the right ZIP: a returned task's upload, the clip in the layout Studio reads, or the stored pack of a
        // task without a clip. (…/package has the clip under the client's own folder name, which is no shot to Studio)
        if (!get.waits) return from(`${base}/download`);
        return from(`${base}/result`).catch((e) => {
            if (e instanceof ApiError && e.status === 404) return from(`${base}/download`);
            throw e;
        });
    }

    /** Into jobs/ and unpacked, once Studio is closed; the older copy goes aside (get.backup) → { file, before, unpacked } */
    function place(get, file) {
        const { t, there, repairOf } = get;
        // all here: the next transfer may start, however long this one waits for Studio to close
        t.done();
        if (!repairOf) get.placed = file;
        t.signal.throwIfAborted();
        t.update({ state: 'running', speed: 0, secondsLeft: null, text: '' });
        const waiting = () => t.update({
            state: 'running', speed: 0, secondsLeft: null,
            text: say('已下载。关闭 Ybtianke Studio 后会放进去。', 'Downloaded. It goes in once Ybtianke Studio is closed.')
        });
        if (there) return replaceShot(there.package, file, get.returned ? repairZip(there.package) : `${there.package}.zip`, (b) => { get.backup = b; }, waiting, t.signal);
        if (repairOf) { get.placed = placeRepair(studioRoot, repairOf, file); file = get.placed; }
        return intoStudio(file, get.pkgName, t.signal, waiting);
    }

    /** The shot the ZIP brought, by its name; one that is no use is refused, with words for the person */
    function shotOf(get, { file, before, unpacked }) {
        const pkg = unpackedShot(file, before, unpacked, studio.list().shots);
        if (!pkg) {
            get.full = [unpacked, ...(unpacked.errors || [])].some((e) => e && e.code === 'disk-full');
            if (get.full) throw said(507, 'disk-full', '磁盘空间不够，镜头没有放进 Studio。清理出空间后再试。', 'The disk is full, so the shot could not go into Studio. Free some space, then try again.');
            const why = (l) => (unpacked.ok ? unpacked.errors || [] : [unpacked]).map((e) => e[l] || e.en).filter(Boolean).join(' ');
            throw said(422, 'not-a-shot', `这个 ZIP 里没有可用的镜头。${why('zh')}`, `This ZIP holds no shot that can be used. ${why('en')}`.trim());
        }
        if (get.backup && pkg !== get.there.package) {
            throw said(422, 'not-a-shot', `下载的 ZIP 是另一个镜头（${pkg}）。你原来的副本没有改动。`, `The ZIP that came is another shot (${pkg}). Your copy is as it was.`);
        }
        // a returned shot Studio does not see as one to fix would be sent back as a first version
        if (get.returned && !studio.list().shots.some((x) => x.package === pkg && x.fix)) {
            throw said(422, 'not-a-shot', '下载的 ZIP 没有被 Studio 认作修改包，所以没有使用。请联系组长。',
                'Studio did not take the ZIP as a shot to fix, so it was not used. Ask your team leader.');
        }
        return pkg;
    }

    /** The new shot is linked to its task, and the old copy given up; then it is opened */
    async function finish(get, came) {
        const { t, returned, version } = get;
        t.signal.throwIfAborted();
        const pkg = shotOf(get, came);
        t.signal.throwIfAborted();
        const old = get.backup ? get.backup.backup : '';
        // the upload's version number (X-M3D-Version), and whether it is a fix: review.js compares it with the site's latest
        studio.setSite(pkg, { taskId: get.taskId, org: get.group, code: str(get.code, 100), downloadedAt: new Date().toISOString(), ...(version ? { version } : {}), ...(returned ? { mode: 'fix' } : {}) });
        if (get.backup) get.backup.commit();
        get.backup = null;
        // (the shot is here: words that could not be fetched now come at the next opening)
        if (returned) await readyToFix(pkg, get.row, get.base, t.signal).catch(() => {});
        t.signal.throwIfAborted();
        // the work begun on the old copy is never moved without a word: where it is
        const keptWork = old && fs.existsSync(path.join(old, 'work', `${pkg}.blend`))
            ? say(`你原来的副本和其中的工作保留在：${old}`, `Your earlier copy, with the work in it, is kept in: ${old}`) : '';
        // straight into Studio, editable; a shot Studio cannot use says why instead
        const shot = studio.list().shots.find((x) => x.package === pkg);
        const problem = !shot || !shot.problem ? '' : shot.lacks === 'blend' ? needsBlend() : shot.problem[lang()] || shot.problem.en;
        const out = problem || !get.open ? null : await openShot(pkg).catch(() => null);
        forgetPending(get.key);
        t.update({ state: 'done', pct: 100, path: came.file, name: pkg, package: pkg, text: [problem, keptWork].filter(Boolean).join(' '), ...(keptWork ? { setAside: old } : {}), ...openedAs(out) });
        if (!t.signal.aborted) transferNote(true, T().toStudio, keptWork ? `${pkg}: ${keptWork}` : pkg);
        send('studio', { changed: true });
    }

    /** It failed or was stopped: the old copy goes back, nothing half done stays, and the transfer says why */
    function giveBack(get, err) {
        const { t, backup, placed } = get;
        if (backup) {
            // what is in jobs/ now came out of this ZIP a moment ago (with Studio open it may be in use: then it stays)
            try { backup.restore({ made: !studio.running() }); } catch (_) { /* looked at below */ }
            // the disk is full: the ZIP can be fetched again, and would only take the room
            if (get.full) fs.rmSync(`${backup.backup}.failed.zip`, { force: true, maxRetries: 3 });
            if (fs.existsSync(backup.backup)) {
                err = said(409, 'studio-open', `没能把你原来的副本放回去。它保留在：${backup.backup}`, `Your earlier copy could not be put back. It is kept in: ${backup.backup}`);
            }
            send('studio', { changed: true });
        }
        err = inUse(err);
        const stopped = t.signal.aborted || isStopped(err);
        // stopped while its ZIP waited in jobs/ (Studio would still unpack it at its next start, linked to no task), or no room for it
        if ((stopped || get.full) && placed && studio.list().zips.includes(path.basename(placed))) fs.rmSync(placed, { force: true, maxRetries: 3 });
        // ended by the person or for good; cut off by signing out or the network, it goes on at the next sign-in
        if (!get.session.aborted && !(err instanceof ApiError && err.status === 0 && !stopped)) forgetPending(get.key);
        t.update({ state: stopped ? 'stopped' : 'failed', ...(stopped ? { text: '' } : failed(err)) });
        if (!stopped) transferNote(false, T().toStudioFailed, `${t.info.name}: ${errorText(err, lang())}`);
    }

    // ---------- A returned shot ----------

    /** Was the returned upload made from the copy here, by the ZIP's own SHA-256? */
    function madeFrom(there, row) {
        const sha = row && row.sub && row.sub.sha;
        const { returned = null } = studio.siteOf(there.package) || {};
        return Boolean(sha && ((returned && returned.sha === sha) || studio.madeHere(there.package, sha)));
    }
    /** Was the copy here fetched from that upload before? By the site's number of it (can: can-download.json) */
    function sameUpload(there, row, can) {
        if (!row) return false; // the site did not say: only a copy without its video comes this far then, and it is fetched again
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

    return { toStudio, resumeToStudio };
}

module.exports = { createToStudio };
