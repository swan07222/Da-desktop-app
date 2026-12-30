'use strict';

// The shots in jobs/: the list (read by Studio's own rules, shots.js), unpacking the ZIPs waiting there, adding shots from a
// USB stick, what the app keeps per shot (work/site.json) and the upload marks. What changes a shot is done by Studio's own
// Python (python.js); this is the reading side and the queue that keeps two changes apart. studio.js puts it together.

const fs = require('fs');
const path = require('path');
const { isLink, isDir, isFile, sha256File } = require('../shared/fsutil');
const { NAME_RE } = require('../shared/shots');
const { addShots, addBlend: copyBlend } = require('./addshots');
const { studioOpen, noShot } = require('./errors');
const { readJson, same, writeJsonAtomic, fileStamp } = require('./files');
const { readJob, madeHere: madeIn, readState, sentZips, MARK_REQUEST, SHA_RE } = require('./shots');

/** The finished ZIPs' digests kept (the oldest read goes first) */
const SHA_KEEP = 500;
/** A finished ZIP that could not be read (antivirus or a copy holds it) is read again after this long */
const SHA_AGAIN_MS = 10e3;
/** The ZIPs the website took that are remembered per shot (site.json sent) */
const SENT_KEEP = 10;
/** Now, as Studio writes the time of a mark (upload.py mark): this PC's time, to the minute */
const markTime = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60e3).toISOString().slice(0, 16).replace('T', ' ');

/**
 * root: Studio's folder; source: the installer's copy of Studio's app folder; own(): the installed version facts;
 * running(): Studio is open; python(), helper(): Studio's Python (python.js); onChange(kind), log: as createStudio's
 */
function createShotList({ root, source, own, running, python, helper, onChange, log }) {
    const app = path.join(root, 'app');
    let words = null; // cards.json of the add-on, kept while the file is the same

    /** The words of Studio's problem cards (the installed add-on's, else the installer's copy): { cards, fallback, shared } or null */
    const cardWords = () => {
        for (const base of [app, source]) {
            const file = base ? path.join(base, 'addon', 'model3d_studio', 'cards.json') : '';
            const stamp = file ? fileStamp(file) : null;
            if (!stamp) continue;
            if (words && words.file === file && same(words.stamp, stamp)) return words.data;
            const data = readJson(file);
            if (data && data.cards && typeof data.cards === 'object') { words = { file, stamp, data }; return data; }
        }
        return null;
    };

    /**
     * The finished ZIPs' digests (upload.finished_zip): read as a stream beside the app, never while it waits; the list shows a
     * ZIP being read with verifying: true and is told again ('shots') once all are known. One that could not be read stays
     * verifying and is tried again: a read that failed says nothing about the ZIP
     */
    const shas = new Map();
    const hashing = new Map();
    const unread = new Set();
    function zipSha(p, key) {
        if (shas.has(key)) { const v = shas.get(key); shas.delete(key); shas.set(key, v); return v; }
        if (!hashing.has(key) && !unread.has(key)) {
            hashing.set(key, sha256File(p).then((v) => {
                shas.set(key, v);
                while (shas.size > SHA_KEEP) shas.delete(shas.keys().next().value);
            }, () => {
                unread.add(key);
                setTimeout(() => { if (unread.delete(key)) onChange('shots'); }, SHA_AGAIN_MS).unref();
            }).finally(() => {
                hashing.delete(key);
                if (!hashing.size) onChange('shots');
            }));
        }
        return null;
    }
    /** The list once every finished ZIP in it is read: for what must be sure (an upload, its checks) */
    async function listVerified() {
        unread.clear(); // the person asks now: what could not be read is tried at once
        for (let i = 0; i < 5; i++) {
            const now = list();
            if (!hashing.size) return now;
            await Promise.all([...hashing.values()]);
        }
        return list();
    }

    function jobNames(jobs) {
        try { return fs.readdirSync(jobs).sort(); } catch (err) {
            if (err.code !== 'ENOENT') log(err);
            return [];
        }
    }

    /** A single stat identifies a regular file and its exact stamp, even when Studio is replacing ZIPs. */
    function pendingZips(jobs, names) {
        const done = readJson(path.join(jobs, '.unpacked.json'), {});
        const pending = new Map();
        for (const name of names) {
            if (!/\.zip$/i.test(name)) continue;
            try {
                const info = fs.statSync(path.join(jobs, name), { bigint: true });
                if (!info.isFile()) continue;
                const stamp = [Number(info.size), info.mtimeNs];
                if (!same(done[name], stamp)) pending.set(name, stamp);
            } catch (err) {
                if (err.code !== 'ENOENT') log(err);
            }
        }
        return pending;
    }

    /** The shots in jobs/, as Studio sees them; ZIPs not unpacked yet are listed apart (Studio unpacks them when it lists) */
    function list() {
        const jobs = path.join(root, 'jobs');
        const names = jobNames(jobs);
        const v = own();
        const cards = cardWords();
        const shots = names.filter((n) => NAME_RE.test(n) && !isLink(path.join(jobs, n)) && isDir(path.join(jobs, n)))
            .map((n) => readJob(root, path.join(jobs, n), v, zipSha, cards));
        const pending = pendingZips(jobs, names);
        const zips = [...pending.keys()];
        const zipErrors = {};
        for (const [name, stamp] of pending) {
            const e = unpackErrors.get(name);
            if (e && same(e.stamp, stamp)) zipErrors[name] = { zh: e.zh, en: e.en };
        }
        return { shots, zips, zipErrors, finished: path.join(root, 'finished'), jobs };
    }

    /**
     * Unpack the ZIPs waiting in jobs/ with Studio's own rules (never while Studio is open: it unpacks them itself),
     * keeping why one could not be used so the list can say it instead of "waiting"
     */
    const unpackErrors = new Map();
    let unpacking = null;
    /** @type {Promise<void>} */
    let lock = Promise.resolve();
    /**
     * Serialize changes to jobs/. Two simultaneous imports could both see a new shot.
     * @template T
     * @param {() => Promise<T>} work
     */
    function exclusive(work) {
        const run = lock.then(work, work);
        lock = run.then(() => {}, () => {});
        return run;
    }
    /**
     * Studio's unpack, now: the helper's whole answer, with errors for every ZIP it could not take. Call it inside exclusive().
     * Never while Studio is open (its own lists unpack them, and the two would race): { ok: false, code: 'studio-open' }
     */
    async function unpackNow() {
        if (running()) return { ok: false, code: 'studio-open', zh: studioOpen().zh, en: studioOpen().en, errors: [] };
        const jobs = path.join(root, 'jobs');
        const stamps = pendingZips(jobs, jobNames(jobs));
        const r = await helper('unpack');
        // (own: about this very ZIP; else none could be tried)
        const errors = r.ok ? (r.errors || []).map((e) => ({ ...e, own: true })) : [...stamps.keys()].map((zip) => ({ zip, ...r }));
        for (const name of stamps.keys()) unpackErrors.delete(name);
        for (const e of errors) {
            const stamp = stamps.get(e.zip);
            if (stamp) unpackErrors.set(e.zip, { zh: e.zh, en: e.en, stamp });
        }
        return { ...r, errors };
    }
    function unpack() {
        if (running()) return Promise.resolve([]);
        if (unpacking) return unpacking;
        unpacking = exclusive(unpackNow).then((r) => r.errors).finally(() => { unpacking = null; });
        return unpacking;
    }

    /** The list, after unpacking any ZIP not tried yet (so a ZIP never just waits) */
    async function listFresh() {
        const now = list();
        if (!running() && python() && now.zips.some((n) => !now.zipErrors[n])) {
            await unpack().catch(() => {});
            return list();
        }
        return now;
    }

    /** One shot's facts the app keeps for it: jobs/<package>/work/site.json */
    function siteOf(pkg) {
        if (!NAME_RE.test(String(pkg || ''))) return null;
        const v = readJson(path.join(root, 'jobs', pkg, 'work', 'site.json'));
        return v && typeof v.taskId === 'string' ? v : null;
    }
    function setSite(pkg, value) {
        if (!NAME_RE.test(pkg) || !isDir(path.join(root, 'jobs', pkg))) throw noShot();
        writeJsonAtomic(path.join(root, 'jobs', pkg, 'work', 'site.json'), value);
    }
    /** Some of a linked shot's facts changed (undefined: taken out), the rest as they are; false when the shot is linked to no task */
    function updateSite(pkg, patch) {
        const site = siteOf(pkg);
        if (!site) return false;
        setSite(pkg, { ...site, ...patch });
        return true;
    }
    /** The website took this ZIP of the shot: kept beside Studio's own mark, which a later copy to a USB stick replaces */
    function noteSent(pkg, sha) {
        const site = siteOf(pkg);
        if (!site || !SHA_RE.test(String(sha || ''))) return false;
        const forgive = (v) => (v === sha ? undefined : v);
        return updateSite(pkg, {
            sent: [...sentZips(site).filter((x) => x.sha !== sha), { sha, at: markTime() }].slice(-SENT_KEEP),
            refusedZip: forgive(site.refusedZip), takenBack: forgive(site.takenBack)
        });
    }
    /** That ZIP does not count as handed in after all. as: 'refusedZip' (the website's checks) or 'takenBack' (by the tasker) */
    function noteNotSent(pkg, sha, as) {
        const site = siteOf(pkg);
        if (!site) return false;
        return updateSite(pkg, { sent: sentZips(site).filter((x) => x.sha !== sha), [as]: sha });
    }
    /** Was this very ZIP (its SHA-256) made from the copy of the shot here? */
    const madeHere = (pkg, sha) => NAME_RE.test(String(pkg || '')) && madeIn(path.join(root, 'jobs', pkg), sha);

    /** Shots from a USB stick or a shared folder (addshots.js) → { added, there, skipped, errors, waiting? } */
    async function add(paths) {
        const out = await addShots(path.join(root, 'jobs'), paths, { running, unpack, lacks: lacksBlend, exclusive });
        onChange('shots');
        return out;
    }
    /** The shot is here with its video only: it waits for the Blender file it is begun from */
    const lacksBlend = (pkg) => list().shots.some((x) => x.package === pkg && x.lacks === 'blend');
    /** That Blender file, picked by the person (addshots.js) */
    async function addBlend(pkg, file) {
        if (!NAME_RE.test(String(pkg || ''))) throw noShot();
        await exclusive(() => copyBlend(path.join(root, 'jobs'), pkg, file, lacksBlend));
        onChange('shots');
    }

    /** The problem Studio shows first for a shot's last check, or null (see shots.js topProblem) */
    function problemOf(pkg) {
        const folder = path.join(root, 'jobs', String(pkg || ''));
        if (!NAME_RE.test(String(pkg || '')) || !isDir(folder) || isLink(folder)) return null;
        return readJob(root, folder, own(), zipSha, cardWords()).top;
    }

    /**
     * What could not be written while Studio held a shot, done once it is closed: the upload marks asked for (work/mark-request.json,
     * see studio-helper.py mark; the helper drops a request whose ZIP was made again since) or not written at all, and the marks of ZIPs
     * the website refused or the tasker took back, which Studio itself would go on showing as uploaded
     */
    async function applyMarks() {
        if (running() || !python()) return;
        const jobs = path.join(root, 'jobs');
        let done = 0;
        for (const n of jobNames(jobs).filter((x) => NAME_RE.test(x))) {
            if (running()) break;
            const work = path.join(jobs, n, 'work');
            const asked = isFile(path.join(work, MARK_REQUEST));
            const site = siteOf(n);
            const { last, uploaded } = site ? readState(work).state : {};
            const sha = (last || {}).zip_sha256 || '';
            const noted = Boolean(sha && (uploaded || {}).sha256 === sha);
            const off = Boolean(sha && (sha === site.refusedZip || sha === site.takenBack));
            let args = null;
            if (off) args = asked || noted ? ['unmark', n, sha] : null;
            else if (asked) args = ['mark', n, String(readJson(path.join(work, MARK_REQUEST), {}).to || 'website'), 'request'];
            else if (sha && !noted && sentZips(site).some((x) => x.sha === sha)) args = ['mark', n, 'website', sha];
            try { if (args && (await helper(...args)).ok) done += 1; } catch (_) { /* tried at the next close */ }
        }
        if (done) onChange('shots');
    }

    /** The shot, from shots (a list the caller read once, for one action) or a fresh list */
    const shotOf = (pkg, shots) => (pkg ? (shots || list().shots).find((s) => s.package === pkg) || null : null);

    /** The shot's passed ZIP in finished/ ('' when none, or while it is still being read: pass shots from listVerified()) */
    function finishedZip(pkg, shots) {
        const shot = shotOf(pkg, shots);
        return shot && shot.zip && !shot.zip.verifying ? path.join(root, 'finished', shot.zip.name) : '';
    }
    /**
     * What Studio's last check of a shot said, as the site's upload fields: studioScore, studioOutcome (passed | failed |
     * unfinished | unchecked), studioChecker (Studio's QC version), studioVersion (Studio's own version). {} for no shot
     */
    function checkFields(pkg, shots) {
        const shot = shotOf(pkg, shots);
        if (!shot) return {};
        const v = own();
        const c = shot.check;
        const outcome = !c ? 'unchecked' : c.outcome === 'passed' ? 'passed' : c.outcome === 'problems' ? 'failed' : 'unfinished';
        return {
            studioOutcome: outcome,
            ...(c && typeof c.score === 'number' ? { studioScore: c.score } : {}),
            ...(v.qc ? { studioChecker: v.qc } : {}),
            ...(v.tool ? { studioVersion: v.tool } : {})
        };
    }
    /** The shot whose finished (and read) ZIP this is, or a copy of it ("x (1).zip", one on a stick): '' when none */
    async function packageOfZip(file, shots) {
        const p = path.resolve(String(file || ''));
        const ready = (shots || list().shots).filter((x) => x.zip && !x.zip.verifying);
        const itself = ready.find((x) => path.resolve(path.join(root, 'finished', x.zip.name)).toLowerCase() === p.toLowerCase());
        if (itself) return itself.package;
        // read only when a finished ZIP has the same size
        const size = isFile(p) ? fs.statSync(p).size : -1;
        const alike = ready.filter((x) => x.zip.size === size);
        if (!alike.length) return '';
        const sha = await sha256File(p).catch(() => '');
        return (alike.find((x) => x.zip.sha256 === sha) || { package: '' }).package;
    }

    return {
        list, listFresh, listVerified, unpack, unpackNow, exclusive, add, addBlend, siteOf, setSite, updateSite, noteSent, noteNotSent, madeHere, problemOf,
        applyMarks, finishedZip, checkFields, packageOfZip
    };
}

module.exports = { createShotList };
