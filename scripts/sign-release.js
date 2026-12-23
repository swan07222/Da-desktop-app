// @ts-check
'use strict';

// Sign a desktop app release on the build PC: node scripts/sign-release.js <installer.exe> --version 1.2.3 [--key <pem>]
// Writes <installer.exe>.sig (base64 Ed25519 of backend/updates/signature.js releaseMessage), which the site stores with
//   node backend/scripts/app-release.js windows <exe> --version 1.2.3 --sig <exe>.sig ...
// The key (private/app-signing/release-key.secret.pem, outside every repo) never leaves this PC. The signature is checked
// against the keys the app trusts before it is written, so a wrong key fails here and not on people's computers.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('node:child_process');
const { sha256File } = require('../backend/shared/fsutil');
const { releaseMessage, signatureGood } = require('../backend/updates/signature');

const DEFAULT_KEY = path.resolve(__dirname, '..', '..', 'private', 'app-signing', 'release-key.secret.pem');

async function main(argv) {
    const file = argv[0];
    const flag = (name) => { const i = argv.indexOf(name); return i > 0 ? argv[i + 1] : ''; };
    const version = flag('--version');
    const keyFile = flag('--key') || process.env.YBTIANKE_RELEASE_KEY || DEFAULT_KEY;
    if (!file || !fs.existsSync(file) || !/^\d+\.\d+\.\d+$/.test(version)) {
        throw new Error('usage: node scripts/sign-release.js <installer.exe> --version x.y.z [--key <pem>]');
    }
    if (path.basename(file) !== `Ybtianke-Setup-${version}.exe`) throw new Error('Installer filename must match the release version');
    if (process.platform !== 'win32') throw new Error('Windows is required for Authenticode verification');
    // Check before reading the private key, including when this CLI runs outside release.ps1.
    const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    execFileSync(shell, ['-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'verify-publisher.ps1'),
        '-Installer', path.resolve(file)], { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] });
    const release = { platform: 'windows', version, file: path.basename(file), sha256: await sha256File(file) };
    const key = crypto.createPrivateKey(fs.readFileSync(keyFile));
    release.signature = crypto.sign(null, Buffer.from(releaseMessage(release), 'utf8'), key).toString('base64');
    if (!signatureGood(release)) throw new Error('this key is not one the app trusts (backend/updates/signature.js TRUSTED)');
    fs.writeFileSync(`${file}.sig`, `${release.signature}\n`);
    console.log(`signed ${release.file} ${version} sha256 ${release.sha256} → ${file}.sig`);
}

main(process.argv.slice(2)).catch((err) => { console.error(err.message); process.exit(1); });
