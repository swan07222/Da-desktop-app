'use strict';

// Files the window sends without carrying their bytes: the window names a file by its path, the main process reads it from
// disk as it goes out (a multipart body streamed from the file, its real progress told as it is read), and a call can be
// stopped by its id. No Electron here, so all of it can be tested.
//
// Which paths: only files the person gave the app. The preload (in its own isolated world, not the page's code) grants the
// paths of files dropped, pasted or picked in a file input (trusted events only; webUtils.getPathForFile); the main
// process's own open dialog grants its answer. A path the window names that was never granted is refused.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ApiError } = require('./api');

/** How long a granted path stays usable (a message being written may sit a while) */
const GRANT_MS = 6 * 60 * 60e3;
const MAX_GRANTS = 200;

const key = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);

/**
 * A path as the app takes it: a string, absolute, a local file (no UNC \\server\share or \\?\ device path: reading one
 * would reach a server on the person's behalf), no NUL. '' when not
 */
function cleanPath(p) {
    if (typeof p !== 'string' || !p || p.length > 4000 || p.includes('\0')) return '';
    if (/^[\\/]{2}/.test(p)) return '';
    if (!path.isAbsolute(p)) return '';
    if (process.platform === 'win32' && !/^[a-zA-Z]:[\\/]/.test(p)) return '';
    return path.resolve(p);
}

/** The paths the person gave the app (dropped, pasted, picked), for a while */
function createGrants({ now = () => Date.now() } = {}) {
    const granted = new Map(); // key → { path, at }
    const prune = () => {
        const t = now();
        for (const [k, v] of granted) if (t - v.at > GRANT_MS) granted.delete(k);
        while (granted.size > MAX_GRANTS) granted.delete(granted.keys().next().value);
    };
    return {
        /** Grant one path (or several); a bad one is ignored */
        grant(paths) {
            for (const p of [].concat(paths || [])) {
                const c = cleanPath(p);
                if (!c) continue;
                granted.delete(key(c));
                granted.set(key(c), { path: c, at: now() });
            }
            prune();
        },
        has(p) {
            prune();
            const c = cleanPath(p);
            return Boolean(c && granted.has(key(c)));
        },
        clear() { granted.clear(); }
    };
}

/** 413 'file-too-large' for a limit of max bytes, naming that limit in both languages */
function tooLarge(max) {
    const mb = Math.floor(max / 1048576 * 100) / 100;
    const size = mb >= 1 ? `${mb} MB` : `${Math.floor(max / 1024 * 100) / 100} KB`;
    return Object.assign(new ApiError(413, 'file-too-large', `The file is larger than ${size}.`), {
        zh: `文件超过 ${size}，不能发送。请压缩，或分成几个小文件再发。`, en: `The file is larger than ${size}, so it cannot be sent. Compress it, or split it into smaller files.`
    });
}

/**
 * The file at p, if the window may send it: granted, a regular file (no link, no folder), at most max bytes. → { path, size,
 * name }. Throws 403 'not-granted', 404 'no-file', 413 'file-too-large' (with zh/en)
 */
function checkUploadPath(p, grants, max) {
    const c = cleanPath(p);
    if (!c || !grants.has(c)) throw new ApiError(403, 'not-granted', 'This file was not given to the app');
    let st;
    try { st = fs.lstatSync(c); } catch (_) { st = null; }
    if (!st || !st.isFile()) {
        throw Object.assign(new ApiError(404, 'no-file', 'The file is not there any more'), { zh: '文件已经不在了，请重新选择。', en: 'The file is not there any more: choose it again.' });
    }
    if (st.size > max) throw tooLarge(max);
    return { path: c, size: st.size, name: path.basename(c) };
}

// a field or file name in a part's header: as browsers write them (HTML's multipart/form-data encoding)
const esc = (s) => String(s).replace(/\r\n|\r|\n/g, '%0D%0A').replace(/"/g, '%22');

/**
 * A multipart/form-data body from parts: { name, value } | { name, filename, type, blob } (a Blob: one from
 * fs.openAsBlob is read from disk only as it is sent). → { type, size, blob }
 */
function multipart(parts) {
    const boundary = `----m3d${crypto.randomBytes(12).toString('hex')}`;
    const chunks = [];
    for (const p of parts) {
        if (p.blob) {
            chunks.push(`--${boundary}\r\nContent-Disposition: form-data; name="${esc(p.name)}"; filename="${esc(p.filename || 'blob')}"\r\nContent-Type: ${p.type || 'application/octet-stream'}\r\n\r\n`, p.blob, '\r\n');
        } else {
            chunks.push(`--${boundary}\r\nContent-Disposition: form-data; name="${esc(p.name)}"\r\n\r\n`, String(p.value).replace(/\r(?!\n)|(?<!\r)\n/g, '\r\n'), '\r\n');
        }
    }
    chunks.push(`--${boundary}--\r\n`);
    const blob = new Blob(chunks);
    return { type: `multipart/form-data; boundary=${boundary}`, size: blob.size, blob };
}

/**
 * The stream of a blob that tells how much of it was read (onProgress(sent, total), at most every 200 ms and once at the end).
 * A fresh stream each call: a request sent again (a sign-in refreshed on the way) reads it from the start
 */
function counted(blob, onProgress = (_sent, _total) => {}, { every = 200 } = {}) {
    const reader = blob.stream().getReader();
    let sent = 0;
    let last = 0;
    return new ReadableStream({
        async pull(c) {
            const { done, value } = await reader.read();
            if (done) {
                try { onProgress(sent, blob.size); } catch (_) { /* only a signal */ }
                c.close();
                return;
            }
            sent += value.byteLength;
            const t = Date.now();
            if (t - last >= every) { last = t; try { onProgress(sent, blob.size); } catch (_) { /* only a signal */ } }
            c.enqueue(value);
        },
        cancel(reason) { return reader.cancel(reason); }
    });
}

/**
 * A streamed body for api.call / api.authed: body is a function (each try gets its own stream), with the headers it needs
 */
function streamed({ type, size, blob }, onProgress) {
    return { body: () => counted(blob, onProgress), headers: { 'Content-Type': type, 'Content-Length': String(size) } };
}

/** The calls under way that the window may stop by id (site.cancel) */
function createCalls() {
    const running = new Map(); // id → AbortController
    const ID = /^[\w-]{1,80}$/;
    return {
        /** A signal for the call with this id (none: no id) */
        start(id) {
            if (!ID.test(String(id || ''))) return { signal: undefined, end: () => {} };
            const c = new AbortController();
            running.get(id)?.abort();
            running.set(id, c);
            return { signal: c.signal, end: () => { if (running.get(id) === c) running.delete(id); } };
        },
        /** Stop it: true when it was under way */
        cancel(id) {
            const c = running.get(String(id || ''));
            if (!c) return false;
            c.abort();
            running.delete(String(id));
            return true;
        },
        size: () => running.size
    };
}

module.exports = { cleanPath, createGrants, tooLarge, checkUploadPath, multipart, counted, streamed, createCalls, GRANT_MS };
