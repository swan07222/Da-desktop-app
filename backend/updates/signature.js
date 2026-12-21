// @ts-check
'use strict';

// Signed releases: an update is installed only when the site's release (GET /api/v1/app/release) carries an Ed25519 signature,
// made on the build PC (scripts/release.ps1 → scripts/sign-release.js) with the key in private/app-signing, of
//     "Ybtianke release\n<platform>\n<version>\n<file>\n<sha256 hex>"
// and the installer electron-updater downloaded has exactly that sha256. The site only stores the signature (it has no key),
// so a changed release.json, latest.yml or installer on the server cannot get an app to run it. No Electron here.

const crypto = require('crypto');
const fs = require('fs');

/** The public keys the app trusts (raw 32 bytes, base64); a new key is added here one release before it is used */
const TRUSTED = ['A6w/WvOR8Nrf9QFQrcN9AEmzbZr4RtWwWoqifReloSI='];

/** The text a release's signature covers */
function releaseMessage({ platform, version, file, sha256 }) {
    return `Ybtianke release\n${platform}\n${version}\n${file}\n${String(sha256).toLowerCase()}`;
}

/** A raw 32-byte Ed25519 public key (base64) as a KeyObject */
function publicKeyOf(raw) {
    const prefix = Buffer.from('302a300506032b6570032100', 'hex'); // SPKI header of an Ed25519 key
    return crypto.createPublicKey({ key: Buffer.concat([prefix, Buffer.from(raw, 'base64')]), format: 'der', type: 'spki' });
}

/** True only when the release's signature is good for one of the keys */
function signatureGood(release, keys = TRUSTED) {
    if (!release || typeof release.signature !== 'string' || !/^[0-9a-f]{64}$/i.test(String(release.sha256 || ''))) return false;
    let sig;
    try { sig = Buffer.from(release.signature, 'base64'); } catch (_) { return false; }
    if (sig.length !== 64) return false;
    const message = Buffer.from(releaseMessage(release), 'utf8');
    return keys.some((k) => {
        try { return crypto.verify(null, message, publicKeyOf(k), sig); } catch (_) { return false; }
    });
}

/** The sha256 (hex) of a file, read as a stream */
function sha256File(file) {
    return new Promise((resolve, reject) => {
        const h = crypto.createHash('sha256');
        fs.createReadStream(file).on('error', reject).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex')));
    });
}

/**
 * The downloaded installer may be installed: the release is signed, it is the version and file electron-updater got, and the
 * file's sha256 is the signed one. { ok } or { ok: false, why }
 */
async function checkDownload(release, { file, version, keys = TRUSTED }) {
    if (!release) return { ok: false, why: 'no release' };
    if (!signatureGood(release, keys)) return { ok: false, why: 'unsigned' };
    if (String(release.version) !== String(version)) return { ok: false, why: 'version' };
    let sum;
    try { sum = await sha256File(file); } catch (_) { return { ok: false, why: 'file' }; }
    return sum === String(release.sha256).toLowerCase() ? { ok: true } : { ok: false, why: 'sha256' };
}

module.exports = { TRUSTED, releaseMessage, signatureGood, sha256File, checkDownload, publicKeyOf };
