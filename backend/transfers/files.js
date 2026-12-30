'use strict';

// Files to and from the site, from the main process:
//   - download(): to disk, with progress; a dropped connection carries on from the bytes already on disk (Range) after a wait
//   - uploadResult(): a tasker's finished ZIP, in pieces from the file on disk, the same steps as the workbench's quick upload
//     (the website's frontend/app/src/areas/workbench/QuickUpload.tsx): start (packName, packSize, packModified, packHead = SHA-256 of the
//     first MB) → { id, received, chunk } → pieces (pieces.js) → finish → { state, ok, text }
// No Electron here, so it can be tested with a stub API (test/files.test.js).

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { sha256File } = require('../shared/fsutil');
const { taskPath } = require('../shared/rules');
const { ApiError, bodyOf, errorOf, discard, retryable } = require('../net/response');
const { sendPieces, sleep, sha256Hex, Stopped, isStopped, PieceError, WAITS, MAX_TRIES, HEAD_BYTES } = require('./pieces');

const ZIP_RE = /\.zip$/i;
const IDLE_MS = 60_000;
const RENAME_WAITS = [200, 500, 1000, 2000, 4000];
/** The least time between two progress reports of a download */
const PROGRESS_MS = 200;

/** SHA-256 (hex) of the first MB of a file: binds a resumable upload to the file it began with */
async function headHash(file) {
    const fh = await fsp.open(file, 'r');
    try {
        const buf = Buffer.alloc(HEAD_BYTES);
        const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0);
        return sha256Hex(buf.subarray(0, bytesRead));
    } finally {
        await fh.close();
    }
}

/** What the window knows a file it gave by (not the path itself) */
const fileKey = (file) => crypto.createHash('sha256').update(file).digest('hex').slice(0, 16);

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

/** dir/name, or dir/name (1).ext … when that file is there already */
function freePath(dir, name) {
    const ext = path.extname(name);
    const stem = name.slice(0, name.length - ext.length);
    let p = path.join(dir, name);
    for (let i = 1; fs.existsSync(p); i++) p = path.join(dir, `${stem} (${i})${ext}`);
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

/**
 * Download api path into dir (the name: `name`, else the site's, else 'download'). Keeps a .part file next to it while it
 * comes; resumes it after a drop (the site serves Range for stored files; a ZIP made on the fly starts again).
 * onProgress(received, total); onVersion(v): the site's X-M3D-Version. Resolves with the saved file's path; throws Stopped or ApiError
 */
async function download(api, { path: urlPath, dir, name = '', fallbackName = 'download', signal, onProgress = (_received, _total) => {},
    onRetry = (_seconds, _received) => {}, onName = (_name) => {}, onPart = (_path) => {}, onVersion = (_version) => {}, wait = sleep, headerTimeout = IDLE_MS, statfs = fsp.statfs, sha256 = '' }) {
    // the whole file's SHA-256, when the caller knows it or the site says it (X-Content-SHA256, Repr-Digest or Digest):
    // checked once it is all on disk, and a file that differs is removed
    const pinned = /^[0-9a-f]{64}$/i.test(String(sha256)) ? String(sha256).toLowerCase() : '';
    const key = partKey(api, urlPath);
    const session = api.sessionSignal?.();
    if (session) signal = signal ? AbortSignal.any([signal, session]) : session;
    let part = name ? partPath(dir, safeName(name), key) : '';
    let previous = {};
    let expect = pinned;
    let finalName = name ? safeName(name) : '';
    let have = 0;
    if (part) {
        onPart(part);
        try {
            have = (await fsp.stat(part)).size;
            previous = JSON.parse(await fsp.readFile(part + '.json', 'utf8')) || {};
        } catch (_) { previous = {}; }
        if (!pinned && !provable(previous)) have = 0;
        // All of it came, but it was stopped before it got its name (paused while it was checked, a crash): asking for what is
        // left answers 416. Its last byte is asked for again: the site says whether the file is still the same one, and
        // the hash of the whole is taken here
        else if (have > 1 && have === previous.total) {
            try { await fsp.truncate(part, have - 1); have -= 1; } catch (_) { /* in use: the 416 below starts it again */ }
        }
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
    for (;;) {
        if (signal?.aborted) throw new Stopped();
        let r;
        const ctrl = new AbortController();
        const stop = () => ctrl.abort();
        signal?.addEventListener('abort', stop, { once: true });
        const headers = { 'Accept-Encoding': 'identity' };
        if (have) {
            headers.Range = `bytes=${have}-`;
            // stored files come with a weak ETag (size and time) and their date: the date is the validator then
            if (strongTag(previous.etag)) headers['If-Range'] = previous.etag;
            else if (previous.modified) headers['If-Range'] = previous.modified;
        }
        const timer = setTimeout(stop, headerTimeout);
        try {
            r = await api.authed(urlPath, { headers, timeoutMs: 0, signal: ctrl.signal });
        } catch (e) {
            signal?.removeEventListener('abort', stop);
            if (signal?.aborted) throw new Stopped();
            // not signed in (the offline tasker), no site address, stopped: nothing to wait for
            if (!(e instanceof ApiError) || e.status !== 0 || e.code === 'offline-mode' || e.code === 'no-site' || (e.code === 'aborted' && !ctrl.signal.aborted)) throw e;
            r = null;
        } finally { clearTimeout(timer); }
        let failed = r ? 0 : -1;
        if (r && r.status === 416 && have > 0) {
            signal?.removeEventListener('abort', stop);
            await discard(r);
            if (pinned && await sha256File(part) === pinned) break;
            have = 0;
            await retry();
            continue;
        }
        if (r && r.status !== 200 && r.status !== 206) {
            // A retry or a redirect doesn't need the error page. Other error bodies still have a deadline.
            const deadline = setTimeout(stop, headerTimeout);
            try {
                const gate = api.gate?.(r);
                if (gate || retryable(r.status) || (r.status >= 300 && r.status < 400)) {
                    await discard(r);
                    if (gate) throw gate;
                    if (!retryable(r.status)) throw new ApiError(r.status, 'moved', 'The site sent this download elsewhere');
                    failed = r.status;
                } else {
                    const body = await bodyOf(r);
                    throw errorOf(r.status, body && typeof body === 'object' ? body : { error: typeof body === 'string' && body.length < 300 ? body : '' });
                }
            } catch (err) {
                if (signal?.aborted) throw new Stopped();
                if (ctrl.signal.aborted) throw new ApiError(0, 'network', 'timeout');
                throw err;
            } finally {
                clearTimeout(deadline);
                signal?.removeEventListener('abort', stop);
            }
        }
        if (failed === 0) {
            if (!finalName) finalName = safeName(dispositionName(r.headers.get('content-disposition')), safeName(fallbackName, 'download'));
            if (!part) { part = partPath(dir, finalName, key); onName(finalName); onPart(part); }
            const resumed = r.status === 206;
            const version = r.headers.get('x-m3d-version')?.trim() || '';
            const etag = r.headers.get('etag') || '';
            const modified = r.headers.get('last-modified') || '';
            const length = Number(r.headers.get('content-length')) || 0;
            const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(r.headers.get('content-range') || '');
            const total = resumed && range ? Number(range[3]) : length;
            const current = {
                total, digest: digestOf(r.headers), etag, modified: Number.isFinite(Date.parse(modified)) ? modified : '',
                version: /^[\w.:-]{1,60}$/.test(version) ? version : ''
            };
            // A byte offset alone cannot identify the representation that produced a partial file.
            if (resumed && (!have || !range || Number(range[1]) !== have || Number(range[2]) !== total - 1
                || total <= have || (length && length !== total - have)
                || (previous.total && previous.total !== total)
                || (previous.etag && previous.etag !== current.etag)
                || (previous.modified && previous.modified !== current.modified)
                || (previous.version && previous.version !== current.version)
                || (previous.digest && current.digest && previous.digest !== current.digest))) {
                signal?.removeEventListener('abort', stop);
                await discard(r);
                have = 0;
                await retry();
                continue;
            }
            if (!resumed) have = 0;
            if (resumed && !current.digest) current.digest = previous.digest || '';
            expect = pinned || current.digest;
            if (signal?.aborted) throw new Stopped();
            // Check before truncation. Some network filesystems cannot report free space.
            if (total && statfs) {
                const disk = await statfs(dir).catch(() => null);
                const reclaim = resumed ? 0 : await fsp.stat(part).then(s => s.size, () => 0);
                if (disk && disk.bsize > 0 && disk.bavail * disk.bsize + reclaim < total - have) {
                    signal?.removeEventListener('abort', stop);
                    await discard(r);
                    throw new ApiError(507, 'disk-full', 'Not enough free space for the download');
                }
            }
            if (signal?.aborted) throw new Stopped();
            let fh;
            try { fh = await fsp.open(part, resumed ? 'a' : 'w'); } catch (e) {
                // antivirus or a lock on the file: a plain error, and the answer is not left half read
                signal?.removeEventListener('abort', stop);
                await discard(r);
                throw new ApiError(500, 'file-write', `Could not write ${path.basename(part)}: ${e && e.code ? e.code : 'error'}`);
            }
            /** @type {NodeJS.Timeout | undefined} */
            let idle;
            const kick = () => { clearTimeout(idle); idle = setTimeout(stop, IDLE_MS); };
            let shown = Date.now();
            try {
                // Truncate the old part before recording its replacement. A torn record forces a full restart.
                if (!resumed) await fsp.writeFile(part + '.json', JSON.stringify(current));
                previous = current;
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
                signal?.removeEventListener('abort', stop);
                if (total && have !== total) throw new Error('unexpected length');
                // a file sent without its length: all of it is here now
                if (!total) onProgress(have, have);
                if (current.version) onVersion(current.version);
                break;
            } catch (e) {
                clearTimeout(idle);
                await fh.close().catch(() => {});
                await discard(r);
                signal?.removeEventListener('abort', stop);
                if (signal?.aborted) throw new Stopped();
                // the disk is full: waiting does not help
                if (e && e.code === 'ENOSPC') throw new ApiError(507, 'disk-full', 'The disk is full');
                if (['EPERM', 'EACCES', 'EROFS', 'EISDIR'].includes(e?.code)) throw new ApiError(500, 'file-write', 'Could not save the download');
                if (!pinned && !provable(current)) have = 0;
                else have = (await fsp.stat(part)).size;
            }
        }
        await retry();
    }
    if (signal?.aborted) throw new Stopped();
    if (expect && await sha256File(part) !== expect) {
        await fsp.rm(part, { force: true });
        await fsp.rm(part + '.json', { force: true });
        throw new ApiError(422, 'bad-checksum', 'The file did not arrive whole');
    }
    if (signal?.aborted) throw new Stopped();
    // antivirus often holds a new file for a moment: a short wait, not a whole download thrown away
    let target = '';
    for (let n = 0; !target; n++) {
        const free = freePath(dir, finalName);
        try { await fsp.rename(part, free); target = free; } catch (e) {
            if (!['EPERM', 'EACCES', 'EBUSY'].includes(e?.code)) throw e;
            if (n >= RENAME_WAITS.length) throw new ApiError(500, 'file-write', 'Could not save the download');
            await wait(RENAME_WAITS[n], signal);
        }
    }
    await fsp.rm(part + '.json', { force: true }).catch(() => {});
    return target;
}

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

/**
 * @typedef {{ expectedZip?: string, unchecked?: boolean, studioScore?: number, studioOutcome?: string,
 *   studioChecker?: string, studioVersion?: string }} UploadFields
 * @typedef {{ start?: (received: number, total: number) => void, progress?: (received: number, total: number) => void,
 *   retry?: (seconds: number) => void, back?: () => void, finishing?: () => void, session?: (id: string) => void }} UploadEvents
 */

/** The site's answer to the start of an upload names it by an id that is safe in an address: anything else is refused */
function needUpload(start) {
    if (!start || typeof start.id !== 'string' || !/^[\w.-]{1,120}$/.test(start.id)) throw new ApiError(500, 'bad-answer');
}

/**
 * Upload a tasker's finished ZIP for one shot: POST /<org>/work/tasks/<id>/uploads (base: another desk's address of it), the pieces, then …/finish.
 * on: { session(id), start(received, total), progress(received, total), retry(seconds), back() } (id: the site's upload). Resolves with the finish answer
 * { state, ok, text } (state queued | checking | done | failed); throws Stopped, PieceError or ApiError
 * @param {ReturnType<typeof import('../net/api').createApi>} api
 * @param {{org: string, taskId: string, base?: string, file: string, signal?: AbortSignal, on?: UploadEvents,
 *   wait?: typeof sleep, fields?: UploadFields, original?: import('node:fs').Stats}} options
 */
async function uploadResult(api, { org, taskId, base = taskPath(org, taskId), file, signal, on = {}, wait, fields = {}, original }) {
    const name = path.basename(file);
    if (!ZIP_RE.test(name)) throw new ApiError(400, 'not-zip', name);
    const stat = await fsp.stat(file);
    if (original && (stat.size !== original.size || stat.mtimeMs !== original.mtimeMs || stat.ino !== original.ino)) {
        throw new ApiError(409, 'file-changed', 'The ZIP changed. Check it again before uploading.');
    }
    if (fields.expectedZip && await sha256File(file) !== fields.expectedZip) {
        throw new ApiError(409, 'file-changed', 'The ZIP differs from the approved copy. Check it again.');
    }
    const url = `${base}/uploads`;
    const form = new URLSearchParams();
    form.set('packName', name);
    form.set('packSize', String(stat.size));
    form.set('packModified', String(Math.floor(stat.mtimeMs) || 0));
    // the server checks the first MB against this when it arrives: the upload stays bound to this file
    form.set('packHead', await headHash(file));
    // unchecked: the tasker confirmed uploading a ZIP Studio has not passed (the site keeps the mark)
    if (fields.unchecked) form.set('unchecked', '1');
    // what Studio's last check of the shot said on this PC (the site shows it beside its own check): known values only
    const score = Number(fields.studioScore);
    if (fields.studioScore !== undefined && fields.studioScore !== null && Number.isFinite(score) && score >= 0 && score <= 1000) form.set('studioScore', String(score));
    if (fields.studioOutcome && ['passed', 'failed', 'unchecked', 'unfinished'].includes(fields.studioOutcome)) form.set('studioOutcome', fields.studioOutcome);
    for (const k of ['studioChecker', 'studioVersion']) if (/^[\w.+-]{1,60}$/.test(String(fields[k] || ''))) form.set(k, String(fields[k]));
    const start = await api.call('POST', url, form, { signal });
    needUpload(start);
    const chunk = Number(start.chunk ?? (8 * 1024 * 1024));
    on.session?.(start.id);
    on.start?.(start.received || 0, stat.size);
    await piecesOf(api, { file, stat, from: Number(start.received ?? 0), chunk, url: (offset) => `${url}/${start.id}/pack?offset=${offset}`, signal, on, wait,
        changed: 'The ZIP changed while it was being sent. Check the shot again and upload it again.' });
    on.finishing?.();
    const end = await finishWithRetry(() => api.call('POST', `${url}/${start.id}/finish`, undefined, { signal, states: true }), { signal, wait: wait || sleep, onRetry: on.retry });
    return { state: String(end.state || ''), ok: Boolean(end.ok), text: String(end.text || '') };
}

/**
 * The bytes of a file on this PC, sent in pieces to url(offset) from where the site has them (stat: the file as the upload was
 * begun with; changed: what is said when it is another one by the end)
 * @param {any} api @param {any} o
 */
async function piecesOf(api, { file, stat, from, chunk, url, signal, on = {}, wait, changed }) {
    const fh = await fsp.open(file, 'r');
    try {
        await sendPieces({
            size: stat.size, from, chunk, signal, pieceHash: true, wait,
            read: async (offset, length) => {
                const buf = Buffer.alloc(length);
                const { bytesRead } = await fh.read(buf, 0, length, offset);
                if (bytesRead !== length) throw new Error('short read');
                return buf;
            },
            put: async (offset, bytes, sha) => {
                let r;
                try {
                    r = await api.authed(url(offset), {
                        method: 'PUT', body: bytes, timeoutMs: 5 * 60e3, signal,
                        headers: { 'Content-Type': 'application/octet-stream', 'X-Piece-SHA256': sha }
                    });
                } catch (e) {
                    if (e instanceof ApiError) return { status: e.status === 0 ? 0 : e.status };
                    return { status: 0 };
                }
                const body = await bodyOf(r);
                const b = body && typeof body === 'object' ? body : {};
                return { status: r.status, received: b.received === undefined ? undefined : Number(b.received), error: typeof b.error === 'string' ? b.error : '' };
            },
            onProgress: (received, sending) => on.progress?.(received + sending, stat.size),
            onBack: () => on.back?.(),
            onRetry: (seconds) => on.retry?.(seconds)
        });
        // saved again while it was sending (Studio, an editor): the pieces would then be from two versions
        const now = await fh.stat();
        if (now.size !== stat.size || now.mtimeMs !== stat.mtimeMs || now.ino !== stat.ino) throw new ApiError(409, 'file-changed', changed);
    } finally {
        await fh.close();
    }
}

/**
 * A file for a general project's task (into: the task's id), or from a client (into: 'client:<project>'), in pieces → the id
 * the site keeps it under until it is handed in. The site knows the file by its name, size and time: sent again, it goes on
 * from what arrived
 * @param {any} api @param {any} o
 */
async function uploadTaskFile(api, { into, file, signal, on = {}, wait = sleep }) {
    const stat = await fsp.stat(file);
    const data = { into, name: path.basename(file), size: stat.size, modified: Math.floor(stat.mtimeMs) || 0 };
    const start = await finishWithRetry(() => api.call('POST', '/work/uploads', data, { signal }), { signal, wait, onRetry: on.retry });
    needUpload(start);
    on.start?.(Number(start.received) || 0, stat.size);
    await piecesOf(api, { file, stat, from: Number(start.received ?? 0), chunk: Number(start.chunk ?? 8 * 1024 * 1024), signal, on, wait,
        url: (offset) => `/work/uploads/${start.id}?offset=${offset}`, changed: 'The file changed while it was being sent. Remove it and choose it again.' });
    return start.id;
}

/** Worth asking the site again: no answer, too slow, too many requests, or the site's own trouble */
const passing = (e) => e instanceof ApiError && e.code !== 'aborted' && retryable(e.status);
/**
 * The last step of an upload, asked again on a passing failure with the pieces' waits (a lost answer to "finish" must not
 * throw away a whole upload that arrived); the site's finish answers a second ask of the same upload as the first
 */
/** @param {() => Promise<any>} ask @param {{ signal?: AbortSignal, wait?: typeof sleep, onRetry?: (seconds: number) => void, tries?: number }} [options] */
async function finishWithRetry(ask, { signal = undefined, wait = sleep, onRetry = (_seconds) => {}, tries = MAX_TRIES } = {}) {
    for (let n = 1; ; n++) {
        if (signal?.aborted) throw new Stopped();
        try {
            return await ask();
        } catch (e) {
            if (!passing(e) || n >= tries) throw e;
            const seconds = WAITS[Math.min(n - 1, WAITS.length - 1)];
            onRetry?.(seconds);
            await wait(seconds * 1000, signal);
        }
    }
}

/** What a finished upload means for the person: waiting for its check, passed, or refused */
function finishVerdict(end) {
    const waiting = end.state === 'queued' || end.state === 'checking';
    const good = waiting || (end.state === 'done' && Boolean(end.ok));
    return { waiting, good };
}

module.exports = { finishWithRetry, download, partPath, partOf, digestOf, uploadResult, uploadTaskFile, fileKey, safeName, dispositionName, finishVerdict, Stopped, isStopped, PieceError };
