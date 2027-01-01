// @ts-check
'use strict';

// Questions about a file or folder that several parts of the main process ask (no Electron here). Each answers false, never
// throws, for one that is not there. And the mark Windows keeps on a file that came from the internet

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

/**
 * Marks a file as one that came from the internet (Windows: the NTFS stream <file>:Zone.Identifier, zone 3, as a browser
 * writes it), so Windows asks before it runs it and Office opens it in Protected View. → was it marked? A drive that keeps no
 * such streams (FAT32, exFAT, many network shares) answers false: the file is as good without it
 */
async function markFromInternet(p, platform = process.platform) {
    if (platform !== 'win32') return false;
    try { await fs.promises.writeFile(`${p}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n'); return true; } catch (_) { return false; }
}

module.exports = { isLink, isDir, isFile, sha256File, markFromInternet };
