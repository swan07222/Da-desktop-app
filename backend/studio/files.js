// @ts-check
'use strict';

// Small file helpers Studio's parts share (studio.js, shots.js, install.js): JSON as Python writes it, whole writes that
// survive a power cut (fsync, then rename), and paths that stay inside a folder. No Electron here.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/** JSON as Studio writes it (Python): whole numbers too big for JavaScript (file times in nanoseconds) stay exact, as BigInt */
function parseJson(text) {
    return JSON.parse(text.replace(/^\uFEFF/, ''), function (_key, value, context) {
        if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value) && context && /^-?\d+$/.test(context.source)) return BigInt(context.source);
        return value;
    });
}
/**
 * @param {string} file
 * @param {any} [fallback]
 * @returns {any}
 */
function readJson(file, fallback = null) {
    try {
        const v = parseJson(fs.readFileSync(file, 'utf8'));
        return v && typeof v === 'object' && !Array.isArray(v) ? v : fallback;
    } catch (_) {
        return fallback;
    }
}
const safeParse = (t) => { try { return JSON.parse(t); } catch (_) { return null; } };

/** Python's == for JSON values (dicts by keys, lists in order; 5 == 5n) */
function same(a, b) {
    if (a === b) return true;
    if (typeof a === 'bigint') return Number.isInteger(b) && a === BigInt(b);
    if (typeof b === 'bigint') return Number.isInteger(a) && BigInt(a) === b;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** rename, tried again a few times while Windows holds the target (a reader, the virus scanner) */
function renameRetry(from, to, waits = [20, 50, 100, 250, 500]) {
    for (let i = 0; ; i++) {
        try { return fs.renameSync(from, to); } catch (e) {
            if (i >= waits.length || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
            pause(waits[i]);
        }
    }
}
/** The bytes on the disk before the rename (as recovery.py record does: write, flush, fsync, replace) */
function writeDurable(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const part = `${file}.${process.pid}.part`;
    const fd = fs.openSync(part, 'w');
    try {
        fs.writeSync(fd, text);
        fs.fsyncSync(fd);
    } finally {
        fs.closeSync(fd);
    }
    try { renameRetry(part, file); } catch (e) { try { fs.rmSync(part, { force: true }); } catch (_) { /* left */ } throw e; }
}
const writeJsonAtomic = (file, value) => writeDurable(file, JSON.stringify(value, null, 2));

function isLink(p) {
    try { return fs.lstatSync(p).isSymbolicLink(); } catch (_) { return false; }
}
/** p when it is under folder and reached through no link (jobs.py inside) */
function inside(folder, p) {
    let at = path.resolve(p);
    const top = path.resolve(folder);
    while (at !== top) {
        const up = path.dirname(at);
        if (up === at || isLink(at)) return null;
        at = up;
    }
    return fs.existsSync(p) ? p : null;
}
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } };

function fileStamp(p) {
    if (!p) return null;
    try {
        const s = fs.statSync(p, { bigint: true });
        return [path.basename(p), Number(s.size), s.mtimeNs];
    } catch (_) {
        return null;
    }
}

/** sha256 of a file, read as a stream (a big ZIP never stops the app) */
function sha256File(p) {
    return new Promise((resolve, reject) => {
        const h = crypto.createHash('sha256');
        fs.createReadStream(p, { highWaterMark: 1 << 20 }).on('error', reject).on('data', (b) => h.update(b)).on('end', () => resolve(h.digest('hex')));
    });
}

const numbers = (text) => (String(text || '').match(/\d+/g) || []).map(Number);
function compareNumbers(a, b) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const d = (a[i] ?? -1) - (b[i] ?? -1);
        if (d) return d;
    }
    return 0;
}

module.exports = { parseJson, readJson, safeParse, same, renameRetry, writeDurable, writeJsonAtomic, isLink, inside, isDir, isFile, fileStamp, sha256File, numbers, compareNumbers };
