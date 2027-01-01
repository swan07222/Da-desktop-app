'use strict';

// A file of the site to disk, from the main process, with progress: a dropped connection carries on from the bytes already on
// disk (Range) after a wait. The other files of the app use it through files.js.
// No Electron here, so it can be tested with a stub API (test/files.test.js, test/downloads.test.js).

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { sha256File, markFromInternet } = require('../shared/fsutil');
const { ApiError, bodyOf, errorOf, discard, retryable } = require('../net/response');
const { sleep, Stopped, WAITS, MAX_TRIES } = require('./pieces');

const IDLE_MS = 60_000;
const RENAME_WAITS = [200, 500, 1000, 2000, 4000];
/** The least time between two progress reports of a download */
const PROGRESS_MS = 200;

/** A name Windows accepts for a file (the site's names may hold characters it does not) */
function safeName(name, fallback = 'file') {
    // cut first, then trim: a cut may end in a dot or a space again, which Windows drops from the name
    const clean = String(name || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().slice(0, 180).replace(/[. ]+$/, '').trim();
    // Windows treats these as devices (con.txt, nul, com1 ...): the write would go nowhere
    return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(clean) ? `_${clean}` : clean || fallback;
}

/**
 * The part file of a download: its name and a short hash of the site address it comes from, so two files of the same name
 * (two chats' "image.png") never write or resume the same part
 */
function partPath(dir, name, urlPath) {
    const tag = crypto.createHash('sha256').update(String(urlPath || '')).digest('hex').slice(0, 10);
    return path.join(dir, `${name}.${tag}.part`);
}

/** What a part file is named after: the address, for this site and account */
const partKey = (api, urlPath) => { const scope = api.downloadScope?.(); return scope ? JSON.stringify([scope, urlPath]) : urlPath; };
/** The part file download() uses for a file whose name is known (a download cancelled before it ran again after a restart) */
const partOf = (api, urlPath, dir, name) => partPath(dir, safeName(name), partKey(api, urlPath));

/** The names downloads are taking at this moment (as Windows compares them): a rename replaces a file of the same name without a word */
const taking = new Set();
const takingKey = (p) => path.resolve(p).toLowerCase();

/** dir/name, or dir/name (1).ext … when that file is there already or another download is taking the name */
function freePath(dir, name) {
    const ext = path.extname(name);
    const stem = name.slice(0, name.length - ext.length);
    let p = path.join(dir, name);
    for (let i = 1; fs.existsSync(p) || taking.has(takingKey(p)); i++) p = path.join(dir, `${stem} (${i})${ext}`);
    return p;
}

/** "attachment; filename*=UTF-8''…" → the file name, '' when there is none */
function dispositionName(header) {
    const h = String(header || '');
    const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(h);
    if (star) { try { return decodeURIComponent(star[1].trim()); } catch (_) { /* below */ } }
    const plain = /filename\s*=\s*"?([^";]+)"?/.exec(h);
    return plain ? plain[1].trim() : '';
}

const strongTag = (value) => typeof value === 'string' && /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(value);
/** A partial file is only carried on when a header of its first answer can prove the file has not changed since */
const provable = (x) => Boolean(strongTag(x.etag) || x.version || x.digest || x.modified);

/** The whole file's SHA-256 (hex) a response names, '' when it names none */
function digestOf(headers) {
    const hex = String(headers.get('x-content-sha256') || '').trim();
    if (/^[0-9a-f]{64}$/i.test(hex)) return hex.toLowerCase();
    // RFC 9530 Repr-Digest: sha-256=:<base64>: ; RFC 3230 Digest: SHA-256=<base64>
    const m = /sha-256=:?([A-Za-z0-9+/=]{43,44}):?/i.exec(`${headers.get('repr-digest') || ''},${headers.get('digest') || ''}`);
    if (!m) return '';
    const b = Buffer.from(m[1], 'base64');
    return b.length === 32 ? b.toString('hex') : '';
}

/** What is on disk of an earlier try, and what its record (.part.json) says of the file it is of → { have, previous } */
async function heldPart(part, pinned) {
    let have = 0;
    let previous = {};
    try {
        have = (await fsp.stat(part)).size;
        previous = JSON.parse(await fsp.readFile(part + '.json', 'utf8')) || {};
    } catch (_) { previous = {}; }
    if (!pinned && !provable(previous)) have = 0;
    // All of it came, but it was stopped before it got its name (paused while it was checked, a crash): asking for what is
    // left answers 416. Its last byte is asked for again: the site says whether the file is still the same one, and
    // the hash of the whole is taken here
    else if (have > 1 && have === previous.total) {
        try { await fsp.truncate(part, have - 1); have -= 1; } catch (_) { /* in use: the 416 starts it again */ }
    }
    return { have, previous };
}

/** The headers that ask for a file from the byte `have` on */
function headersFrom(have, previous) {
    /** @type {Record<string, string>} */
    const headers = { 'Accept-Encoding': 'identity' };
    if (have) {
        headers.Range = `bytes=${have}-`;
        // stored files come with a weak ETag (size and time) and their date: the date is the validator then
        if (strongTag(previous.etag)) headers['If-Range'] = previous.etag;
        else if (previous.modified) headers['If-Range'] = previous.modified;
    }
    return headers;
}

/** The site's answer; null: there was none, which is worth waiting for. ctrl ends the request, signal is the person's stop */
async function ask(api, urlPath, { headers, ctrl, signal, headerTimeout }) {
    const timer = setTimeout(() => ctrl.abort(), headerTimeout);
    try {
        return await api.authed(urlPath, { headers, timeoutMs: 0, signal: ctrl.signal });
    } catch (e) {
        if (signal?.aborted) throw new Stopped();
        // not signed in (the offline tasker), no site address, stopped: nothing to wait for
        if (!(e instanceof ApiError) || e.status !== 0 || e.code === 'offline-mode' || e.code === 'no-site' || (e.code === 'aborted' && !ctrl.signal.aborted)) throw e;
        return null;
    } finally { clearTimeout(timer); }
}

/** An answer that is not the file: thrown as what it means, unless asking again later may help */
async function refused(api, r, { ctrl, signal, headerTimeout }) {
    // A retry or a redirect doesn't need the error page. Other error bodies still have a deadline.
    const deadline = setTimeout(() => ctrl.abort(), headerTimeout);
    try {
        const gate = api.gate?.(r);
        if (gate || retryable(r.status) || (r.status >= 300 && r.status < 400)) {
            await discard(r);
            if (gate) throw gate;
            if (!retryable(r.status)) throw new ApiError(r.status, 'moved', 'The site sent this download elsewhere');
            return;
        }
        const body = await bodyOf(r);
        throw errorOf(r.status, body && typeof body === 'object' ? body : { error: typeof body === 'string' && body.length < 300 ? body : '' });
    } catch (err) {
        if (signal?.aborted) throw new Stopped();
        if (ctrl.signal.aborted) throw new ApiError(0, 'network', 'timeout');
        throw err;
    } finally {
        clearTimeout(deadline);
    }
}

/** What an answer says of the file: record is kept beside the part (.part.json), range is where this answer begins and ends */
function factsOf(r) {
    const resumed = r.status === 206;
    const version = r.headers.get('x-m3d-version')?.trim() || '';
    const modified = r.headers.get('last-modified') || '';
    const length = Number(r.headers.get('content-length')) || 0;
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(r.headers.get('content-range') || '');
    const total = resumed && range ? Number(range[3]) : length;
    const record = {
        total, digest: digestOf(r.headers), etag: r.headers.get('etag') || '', modified: Number.isFinite(Date.parse(modified)) ? modified : '',
        version: /^[\w.:-]{1,60}$/.test(version) ? version : ''
    };
    return { resumed, length, range, total, record };
}

/**
 * Do these bytes go on exactly where the part ends, of the same file? A byte offset alone cannot identify the representation
 * that produced a partial file
 */
function goesOn({ length, range, total, record }, have, previous) {
    if (!have || !range || Number(range[1]) !== have || Number(range[2]) !== total - 1) return false;
    if (total <= have || (length && length !== total - have)) return false;
    if (['total', 'etag', 'modified', 'version'].some((k) => previous[k] && previous[k] !== record[k])) return false;
    return !(previous.digest && record.digest && previous.digest !== record.digest);
}

/** Is there room for the bytes still to come? Some network filesystems cannot report free space: then it is tried */
async function hasRoom(statfs, dir, needed, part, resumed) {
    const disk = await statfs(dir).catch(() => null);
    // (a part begun again gives its own room back)
    const reclaim = resumed ? 0 : await fsp.stat(part).then(s => s.size, () => 0);
    return !(disk && disk.bsize > 0 && disk.bavail * disk.bsize + reclaim < needed);
}

/**
 * The answer's bytes onto the part file, from `have` on → how much of the file is there; throws when it ends early.
 * ctrl: ends the request when nothing comes for a while
 */
async function receive(r, fh, { part, have, facts, ctrl, onProgress }) {
    const { total, resumed, record } = facts;
    /** @type {NodeJS.Timeout | undefined} */
    let idle;
    const kick = () => { clearTimeout(idle); idle = setTimeout(() => ctrl.abort(), IDLE_MS); };
    let shown = Date.now();
    try {
        // Truncate the old part before recording its replacement. A torn record forces a full restart.
        if (!resumed) await fsp.writeFile(part + '.json', JSON.stringify(record));
        kick();
        onProgress(have, total);
        for await (const chunk of r.body) {
            await fh.writeFile(chunk);
            have += chunk.length;
            kick();
            const now = Date.now();
            if (now - shown >= PROGRESS_MS || (total && have >= total)) { shown = now; onProgress(have, total); }
        }
        clearTimeout(idle);
        await fh.close();
        if (total && have !== total) throw new Error('unexpected length');
        return have;
    } catch (e) {
        clearTimeout(idle);
        await fh.close().catch(() => {});
        await discard(r);
        throw e;
    }
}

/** The whole part file gets its name, a free one in dir → its path. Antivirus often holds a new file for a moment: a short wait, not a whole download thrown away */
async function giveName(part, dir, name, wait, signal) {
    for (let n = 0; ; n++) {
        const free = freePath(dir, name);
        const key = takingKey(free);
        taking.add(key);
        try { await fsp.rename(part, free); return free; } catch (e) {
            if (!['EPERM', 'EACCES', 'EBUSY'].includes(e?.code)) throw e;
            if (n >= RENAME_WAITS.length) throw new ApiError(500, 'file-write', 'Could not save the download');
        } finally { taking.delete(key); }
        await wait(RENAME_WAITS[n], signal);
    }
}

/**
 * Download api path into dir (the name: `name`, else the site's, else 'download'). Keeps a .part file next to it while it
 * comes; resumes it after a drop (the site serves Range for stored files; a ZIP made on the fly starts again).
 * onProgress(received, total); onVersion(v): the site's X-M3D-Version. Resolves with the saved file's path; throws Stopped or ApiError.
 * mark: the saved file is marked as one from the internet (fsutil.js markFromInternet), as a browser's download is; false
 * for what goes into Studio's own folders (a shot's ZIP, its video), which no person opens by hand
 */
async function download(api, { path: urlPath, dir, name = '', fallbackName = 'download', signal, onProgress = (_received, _total) => {},
    onRetry = (_seconds, _received) => {}, onName = (_name) => {}, onPart = (_path) => {}, onVersion = (_version) => {}, wait = sleep, headerTimeout = IDLE_MS, statfs = fsp.statfs, sha256 = '', mark = true, markFile = markFromInternet }) {
    // the whole file's SHA-256, when the caller knows it or the site says it (X-Content-SHA256, Repr-Digest or Digest):
    // checked once it is all on disk, and a file that differs is removed
    const pinned = /^[0-9a-f]{64}$/i.test(String(sha256)) ? String(sha256).toLowerCase() : '';
    const key = partKey(api, urlPath);
    const session = api.sessionSignal?.();
    if (session) signal = signal ? AbortSignal.any([signal, session]) : session;
    let finalName = name ? safeName(name) : '';
    let part = name ? partPath(dir, finalName, key) : '';
    let previous = {};
    let have = 0;
    let expect = pinned;
    if (part) {
        onPart(part);
        ({ have, previous } = await heldPart(part, pinned));
    }
    let tries = 0;
    let furthest = have;
    async function retry() {
        if (signal?.aborted) throw new Stopped();
        // The limit is for a connection that brings nothing. One that drops often but moves on may finish.
        if (have > furthest) { furthest = have; tries = 0; }
        if (++tries > MAX_TRIES) throw new ApiError(0, 'network', 'connection lost');
        const seconds = WAITS[Math.min(tries - 1, WAITS.length - 1)];
        onRetry(seconds, have);
        await wait(seconds * 1000, signal);
    }
    /** Asks for what is missing and saves it → is all of it on disk now? */
    async function attempt(ctrl) {
        const r = await ask(api, urlPath, { headers: headersFrom(have, previous), ctrl, signal, headerTimeout });
        if (!r) return false;
        if (r.status === 416 && have > 0) {
            await discard(r);
            if (pinned && await sha256File(part) === pinned) return true;
            have = 0;
            return false;
        }
        if (r.status !== 200 && r.status !== 206) {
            await refused(api, r, { ctrl, signal, headerTimeout });
            return false;
        }
        if (!finalName) finalName = safeName(dispositionName(r.headers.get('content-disposition')), safeName(fallbackName, 'download'));
        if (!part) { part = partPath(dir, finalName, key); onName(finalName); onPart(part); }
        const facts = factsOf(r);
        const { resumed, total, record } = facts;
        if (resumed && !goesOn(facts, have, previous)) {
            await discard(r);
            have = 0;
            return false;
        }
        if (!resumed) have = 0;
        else if (!record.digest) record.digest = previous.digest || '';
        expect = pinned || record.digest;
        if (signal?.aborted) throw new Stopped();
        // before the old part is emptied
        if (total && statfs && !await hasRoom(statfs, dir, total - have, part, resumed)) {
            await discard(r);
            throw new ApiError(507, 'disk-full', 'Not enough free space for the download');
        }
        if (signal?.aborted) throw new Stopped();
        let fh;
        try { fh = await fsp.open(part, resumed ? 'a' : 'w'); } catch (e) {
            // antivirus or a lock on the file: a plain error, and the answer is not left half read
            await discard(r);
            throw new ApiError(500, 'file-write', `Could not write ${path.basename(part)}: ${e && e.code ? e.code : 'error'}`);
        }
        previous = record;
        try {
            have = await receive(r, fh, { part, have, facts, ctrl, onProgress });
            // a file sent without its length: all of it is here now
            if (!total) onProgress(have, have);
            if (record.version) onVersion(record.version);
            return true;
        } catch (e) {
            if (signal?.aborted) throw new Stopped();
            // the disk is full: waiting does not help
            if (e && e.code === 'ENOSPC') throw new ApiError(507, 'disk-full', 'The disk is full');
            if (['EPERM', 'EACCES', 'EROFS', 'EISDIR'].includes(e?.code)) throw new ApiError(500, 'file-write', 'Could not save the download');
            have = !pinned && !provable(record) ? 0 : (await fsp.stat(part)).size;
            return false;
        }
    }
    for (let whole = false; !whole;) {
        if (signal?.aborted) throw new Stopped();
        const ctrl = new AbortController();
        const stop = () => ctrl.abort();
        signal?.addEventListener('abort', stop, { once: true });
        try { whole = await attempt(ctrl); } finally { signal?.removeEventListener('abort', stop); }
        if (!whole) await retry();
    }
    if (signal?.aborted) throw new Stopped();
    if (expect && await sha256File(part) !== expect) {
        await fsp.rm(part, { force: true });
        await fsp.rm(part + '.json', { force: true });
        throw new ApiError(422, 'bad-checksum', 'The file did not arrive whole');
    }
    if (signal?.aborted) throw new Stopped();
    const target = await giveName(part, dir, finalName, wait, signal);
    await fsp.rm(part + '.json', { force: true }).catch(() => {});
    // (a drive that cannot keep the mark still has the file: the download is done either way)
    if (mark) await Promise.resolve().then(() => markFile(target)).catch(() => {});
    return target;
}

module.exports = { download, partPath, partOf, digestOf, safeName, dispositionName };
