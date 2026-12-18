'use strict';

// Files to and from the site, from the main process:
//   - download(): to disk, with progress; a dropped connection carries on from the bytes already on disk (Range) after a wait
//   - uploadResult(): a tasker's finished ZIP, in pieces from the file on disk, the same steps as the workbench's quick upload
//     (frontend/app/src/areas/workbench/QuickUpload.tsx): start (packName, packSize, packModified, packHead = SHA-256 of the
//     first MB) → { id, received, chunk } → pieces (pieces.js) → finish → { state, ok, text }
// No Electron here, so it can be tested with a stub API (test/files.test.js).

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { ApiError, bodyOf, errorOf } = require('../net/api');
const { sendPieces, sleep, sha256Hex, Stopped, PieceError, WAITS, MAX_TRIES, HEAD_BYTES } = require('./pieces');

const ZIP_RE = /\.zip$/i;
const IDLE_MS = 60_000;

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

/** A name Windows accepts for a file (the site's names may hold characters it does not) */
const PROGRESS_MS = 200;      // the least time between two progress reports of a download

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
    const tag = require('crypto').createHash('sha256').update(String(urlPath || '')).digest('hex').slice(0, 10);
    return path.join(dir, `${name}.${tag}.part`);
}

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

const retryable = (status) => status === 0 || status === 408 || status === 429 || status >= 500;

/**
 * Download api path into dir (the name: `name`, else the site's, else 'download'). Keeps a .part file next to it while it
 * comes; resumes it after a drop (the site serves Range for stored files; a ZIP made on the fly starts again).
 * onProgress(received, total); onVersion(v): the site's X-M3D-Version. Resolves with the saved file's path; throws Stopped or ApiError
 */
async function download(api, { path: urlPath, dir, name = '', fallbackName = 'download', signal, onProgress = () => {}, onRetry = () => {}, onName = () => {}, onPart = () => {}, onVersion = () => {}, wait = sleep, sha256 = '' }) {
    // the whole file's SHA-256, when the caller knows it or the site says it (X-Content-SHA256, Repr-Digest or Digest):
    // checked once it is all on disk, and a file that differs is removed
    let expect = /^[0-9a-f]{64}$/i.test(String(sha256)) ? String(sha256).toLowerCase() : '';
    let part = name ? partPath(dir, safeName(name), urlPath) : '';
    let finalName = name ? safeName(name) : '';
    let have = 0;
    if (part) {
        onPart(part);
        try { have = (await fsp.stat(part)).size; } catch (_) { have = 0; }
    }
    let tries = 0;
    for (;;) {
        if (signal?.aborted) throw new Stopped();
        let r;
        const ctrl = new AbortController();
        const stop = () => ctrl.abort();
        signal?.addEventListener('abort', stop, { once: true });
        try {
            r = await api.authed(urlPath, { headers: have ? { Range: `bytes=${have}-` } : {}, timeoutMs: 0, signal: ctrl.signal });
        } catch (e) {
            signal?.removeEventListener('abort', stop);
            if (signal?.aborted) throw new Stopped();
            // not signed in (the offline tasker), no site address, stopped: nothing to wait for
            if (!(e instanceof ApiError) || e.status !== 0 || e.code === 'offline-mode' || e.code === 'no-site' || e.code === 'aborted') throw e;
            r = null;
        }
        let failed = r ? 0 : -1;
        if (r && r.status === 416 && have > 0) {
            signal?.removeEventListener('abort', stop);
            // all of it is on disk already: only believed when a checksum will confirm it. Otherwise the part may belong to
            // another (longer) file with the same name: start again from nothing
            if (expect) break;
            try { await r.arrayBuffer(); } catch (_) { /* gone */ }
            await fsp.rm(part, { force: true }).catch(() => {});
            have = 0;
            continue;
        }
        if (r && r.status !== 200 && r.status !== 206) {
            signal?.removeEventListener('abort', stop);
            // sent to a gate (no password yet, an admin without two-step sign-in): the person has a step to do first
            const gate = api.gate ? api.gate(r) : null;
            if (gate) { try { await r.arrayBuffer(); } catch (_) { /* gone */ } throw gate; }
            const body = await bodyOf(r);
            if (r.status >= 300 && r.status < 400) throw new ApiError(r.status, 'moved', 'The site sent this download elsewhere');
            if (!retryable(r.status)) throw errorOf(r.status, body && typeof body === 'object' ? body : { error: typeof body === 'string' && body.length < 300 ? body : '' });
            failed = r.status;
        }
        if (failed === 0) {
            if (!expect) expect = digestOf(r.headers);
            // the site's version number of the upload this file is (X-M3D-Version): kept with the shot, for "is there a newer one?"
            const version = String(r.headers.get('x-m3d-version') || '').trim();
            if (/^[\w.:-]{1,60}$/.test(version)) onVersion(version);
            if (!finalName) finalName = safeName(dispositionName(r.headers.get('content-disposition')), safeName(fallbackName, 'download'));
            if (!part) { part = partPath(dir, finalName, urlPath); onName(finalName); onPart(part); }
            const resumed = r.status === 206;
            if (!resumed) have = 0;
            // a 206 must go on from exactly where the part ends: anything else would stitch two pieces wrongly
            const start = /^\s*bytes\s+(\d+)-/i.exec(r.headers.get('content-range') || '');
            if (resumed && (!start || Number(start[1]) !== have)) {
                signal?.removeEventListener('abort', stop);
                try { await r.body?.cancel(); } catch (_) { /* gone */ }
                await fsp.rm(part, { force: true }).catch(() => {});
                have = 0;
                continue;
            }
            const length = Number(r.headers.get('content-length')) || 0;
            const range = /\/(\d+)\s*$/.exec(r.headers.get('content-range') || '');
            const total = range ? Number(range[1]) : length ? have + length : 0;
            let fh;
            try { fh = await fsp.open(part, resumed ? 'a' : 'w'); } catch (e) {
                // antivirus or a lock on the file: a plain error, and the answer is not left half read
                signal?.removeEventListener('abort', stop);
                try { await r.body?.cancel(); } catch (_) { /* gone */ }
                throw new ApiError(500, 'file-write', `Could not write ${path.basename(part)}: ${e && e.code ? e.code : 'error'}`);
            }
            let idle = null;
            const kick = () => { clearTimeout(idle); idle = setTimeout(stop, IDLE_MS); };
            let shown = Date.now();
            try {
                kick();
                onProgress(have, total);
                for await (const chunk of r.body) {
                    await fh.write(chunk);
                    have += chunk.length;
                    if (tries) { tries = 0; }
                    kick();
                    const now = Date.now();
                    if (now - shown >= PROGRESS_MS || (total && have >= total)) { shown = now; onProgress(have, total); }
                }
                clearTimeout(idle);
                await fh.close();
                signal?.removeEventListener('abort', stop);
                if (total && have < total) throw new Error('short');
                break;
            } catch (e) {
                clearTimeout(idle);
                await fh.close().catch(() => {});
                signal?.removeEventListener('abort', stop);
                if (signal?.aborted) throw new Stopped();
                // the disk is full: waiting does not help
                if (e && e.code === 'ENOSPC') throw new ApiError(507, 'disk-full', 'The disk is full');
                failed = -1;
            }
        }
        tries += 1;
        if (tries > MAX_TRIES) throw new ApiError(0, 'network', 'connection lost');
        const seconds = WAITS[Math.min(tries - 1, WAITS.length - 1)];
        onRetry(seconds, have);
        await wait(seconds * 1000, signal);
    }
    if (expect && await fileSha256(part) !== expect) {
        await fsp.rm(part, { force: true });
        throw new ApiError(422, 'bad-checksum', 'The file did not arrive whole');
    }
    const target = freePath(dir, finalName);
    await fsp.rename(part, target);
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

async function fileSha256(file) {
    const h = require('crypto').createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) h.update(chunk);
    return h.digest('hex');
}

/**
 * Upload a tasker's finished ZIP for one shot: POST /<org>/work/tasks/<id>/uploads, the pieces, then …/finish.
 * on: { start(received, total), progress(received, total), retry(seconds), back() }. Resolves with the finish answer
 * { state, ok, text } (state queued | checking | done | failed); throws Stopped, PieceError or ApiError
 */
async function uploadResult(api, { org, taskId, file, signal, on = {}, wait, fields = {} }) {
    const name = path.basename(file);
    if (!ZIP_RE.test(name)) throw new ApiError(400, 'not-zip', name);
    const stat = await fsp.stat(file);
    const url = `/${encodeURIComponent(org)}/work/tasks/${encodeURIComponent(taskId)}/uploads`;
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
    if (['passed', 'failed', 'unchecked', 'unfinished'].includes(fields.studioOutcome)) form.set('studioOutcome', fields.studioOutcome);
    for (const k of ['studioChecker', 'studioVersion']) if (/^[\w.+-]{1,60}$/.test(String(fields[k] || ''))) form.set(k, String(fields[k]));
    const start = await api.call('POST', url, form, { signal });
    if (!start || typeof start.id !== 'string' || !/^[\w.-]{1,120}$/.test(start.id)) throw new ApiError(500, 'bad-answer');
    const chunk = Number(start.chunk) > 0 ? Number(start.chunk) : 8 * 1024 * 1024;
    on.start?.(start.received || 0, stat.size);
    const fh = await fsp.open(file, 'r');
    try {
        await sendPieces({
            size: stat.size, from: Number(start.received) || 0, chunk, signal, pieceHash: true, wait,
            read: async (offset, length) => {
                const buf = Buffer.alloc(length);
                const { bytesRead } = await fh.read(buf, 0, length, offset);
                if (bytesRead !== length) throw new Error('short read');
                return buf;
            },
            put: async (offset, bytes, sha) => {
                let r;
                try {
                    r = await api.authed(`${url}/${start.id}/pack?offset=${offset}`, {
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
        // Studio may have saved the shot again while it was sending: the pieces would then be from two versions
        const now = await fh.stat();
        if (now.size !== stat.size || Math.floor(now.mtimeMs) !== Math.floor(stat.mtimeMs)) throw new ApiError(409, 'file-changed', 'The ZIP changed while it was being sent. Check the shot again and upload it again.');
    } finally {
        await fh.close();
    }
    const end = await finishWithRetry(() => api.call('POST', `${url}/${start.id}/finish`, undefined, { signal }), { signal, wait: wait || sleep, onRetry: on.retry });
    return { state: String(end.state || ''), ok: Boolean(end.ok), text: String(end.text || '') };
}

/** Worth asking the site again: no answer, too slow, too many requests, or the site's own trouble */
const passing = (e) => e instanceof ApiError && e.code !== 'aborted' && (e.status === 0 || e.status === 408 || e.status === 429 || e.status >= 500);
/**
 * The last step of an upload, asked again on a passing failure with the pieces' waits (a lost answer to "finish" must not
 * throw away a whole upload that arrived); the site's finish answers a second ask of the same upload as the first
 */
async function finishWithRetry(ask, { signal, wait = sleep, onRetry = () => {}, tries = MAX_TRIES } = {}) {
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

module.exports = { finishWithRetry, download, partPath, digestOf, fileSha256, uploadResult, headHash, safeName, freePath, dispositionName, finishVerdict, Stopped, PieceError, ZIP_RE };
