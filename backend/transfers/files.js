'use strict';

// Files to and from the site, from the main process:
//   - download() (download.js): to disk, with progress and resume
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
const { ApiError, bodyOf, retryable } = require('../net/response');
const { sendPieces, sleep, sha256Hex, Stopped, isStopped, PieceError, WAITS, MAX_TRIES, HEAD_BYTES } = require('./pieces');
const { download, partPath, partOf, digestOf, safeName, dispositionName } = require('./download');

const ZIP_RE = /\.zip$/i;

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
