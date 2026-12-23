// @ts-check
'use strict';

// Questions about a file or folder that several parts of the main process ask (no Electron here). Each answers false, never
// throws, for one that is not there

const fs = require('fs');
const crypto = require('crypto');

function isLink(p) {
    try { return fs.lstatSync(p).isSymbolicLink(); } catch (_) { return false; }
}
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } };

/** sha256 of a file, read as a stream (a big ZIP never stops the app) */
function sha256File(p) {
    return new Promise((resolve, reject) => {
        const h = crypto.createHash('sha256');
        fs.createReadStream(p, { highWaterMark: 1 << 20 }).on('error', reject).on('data', (b) => h.update(b)).on('end', () => resolve(h.digest('hex')));
    });
}

module.exports = { isLink, isDir, isFile, sha256File };
