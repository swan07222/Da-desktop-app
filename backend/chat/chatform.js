'use strict';

// The multipart body of one chat message with a file the window pasted or dropped (channel chat.sendData): the same form
// chat.sendFile posts (cid, text, the file), plus shots and @mentions. Kept apart from Electron so it can be tested.

const { ApiError } = require('../net/api');
const { validId } = require('../shared/rules');
const { safeName } = require('../transfers/files');
const { tooLarge } = require('../net/upload');

/** The largest file a chat message may carry when the site does not say (an older one, or not asked yet) */
const CHAT_FILE_MAX = 50 * 1024 * 1024;
/** What the site said this person may attach (maxAttachmentBytes), per session: a sign-out or another account starts anew */
const limits = new WeakMap();
/** Keep the limit in an answer of the site's chat API; one without it (an older site) goes back to the default */
function noteFileLimit(session, out) {
    if (!session) return;
    const max = out?.maxAttachmentBytes;
    if (Number.isSafeInteger(max) && max > 0) limits.set(session, max);
    else limits.delete(session);
}
const fileLimit = (session) => limits.get(session) ?? CHAT_FILE_MAX;
const MAX_TEXT = 4000;
const MAX_SHOTS = 5;
const MAX_MENTIONS = 20;
const TYPE_RE = /^[a-z0-9][\w.+-]{0,60}\/[\w.+-]{1,100}$/i;

/** A time as a file name takes it: 2026-12-23T10-20-30 */
const timeName = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const bad = (what) => new ApiError(400, 'bad-request', what);

/** bytes from the window (Uint8Array, ArrayBuffer, Buffer) → Buffer, or null */
function bytesOf(v) {
    if (v instanceof Uint8Array) {
        // Blob inputs must have ordinary ArrayBuffer backing. Copy shared memory before use.
        if (!(v.buffer instanceof ArrayBuffer)) return Buffer.from(v);
        return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
    }
    if (v instanceof ArrayBuffer) return Buffer.from(v);
    return null;
}

/** A list of ids (at most max) from the window, or a 400 */
function idsOf(v, max, what) {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || v.length > max || !v.every((x) => validId(String(x)))) throw bad(what);
    return [...new Set(v.map(String))];
}

/**
 * { name, type, bytes, text, shots, mentions, replyTo, voice } → { form, name, size }. Refuses a missing or empty file, one over the
 * size limit (413 file-too-large, with zh/en), bad ids. file: the file on disk instead of bytes ({ blob, size, name }: a path
 * the window named, already checked by net/upload.js checkUploadPath), read only as it is sent. max: the size limit in bytes
 */
/** @param {{ blob: Blob, size: number, name: string } | null} [file] */
function chatDataForm(cid, o, file = null, max = CHAT_FILE_MAX) {
    if (!o || typeof o !== 'object') throw bad('no file');
    if (!validId(cid || 'x')) throw bad('bad cid');
    const buf = file ? null : bytesOf(o.bytes);
    const length = file ? file.size : buf ? buf.length : 0;
    if (!length) throw bad('no file');
    if (length > max) throw tooLarge(max);
    const type = typeof o.type === 'string' && TYPE_RE.test(o.type) ? o.type : 'application/octet-stream';
    const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp' }[type] || 'bin';
    const given = file && file.name ? file.name : o.name;
    const name = safeName(typeof given === 'string' ? given.slice(0, 200) : '', `pasted-${timeName()}.${ext}`);
    const text = typeof o.text === 'string' ? o.text.slice(0, MAX_TEXT) : '';
    const shots = idsOf(o.shots, MAX_SHOTS, 'bad shots');
    const mentions = idsOf(o.mentions, MAX_MENTIONS, 'bad mentions');
    const form = new FormData();
    if (cid) form.append('cid', cid);
    if (text.trim()) form.append('text', text);
    if (o.replyTo !== undefined) {
        if (!Number.isSafeInteger(o.replyTo) || o.replyTo <= 0) throw bad('bad reply');
        form.append('replyTo', String(o.replyTo));
    }
    if (o.voice !== undefined) {
        if (!Number.isSafeInteger(o.voice) || o.voice <= 0 || o.voice > 5 * 60_000 || !type.startsWith('audio/')) throw bad('bad voice');
        form.append('voice', String(o.voice));
    }
    // repeated fields: the site reads one or many (chat.js mentionsOf, shot-links.js listOf)
    for (const s of shots) form.append('shots', s);
    for (const m of mentions) form.append('mentions', m);
    form.append('file', file ? file.blob : new Blob([/** @type {Uint8Array<ArrayBuffer>} */ (buf)], { type }), name);
    return { form, name, size: length };
}

/** A FormData's entries as net/upload.js multipart takes them (files stay Blobs: nothing is read here) */
function partsOf(form) {
    const parts = [];
    for (const [name, v] of form.entries()) {
        if (typeof v === 'string') parts.push({ name, value: v });
        else parts.push({ name, filename: v.name || 'blob', type: v.type || 'application/octet-stream', blob: v });
    }
    return parts;
}

module.exports = { chatDataForm, partsOf, bytesOf, noteFileLimit, fileLimit, timeName, TYPE_RE, CHAT_FILE_MAX };
