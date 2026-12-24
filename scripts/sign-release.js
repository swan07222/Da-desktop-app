// @ts-check
'use strict';

// Sign a desktop app release on the build PC: node scripts/sign-release.js <installer.exe> --version 1.2.3 [--key <pem>] [--unsigned]
// --unsigned: there is no Windows code-signing certificate. Authenticode is not checked and the proof says so; the update
// signature, which installed apps check, is made the same way.
// Writes <installer.exe>.sig for the updater and <installer.exe>.publisher.json for the site. Stage both with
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
    const unsigned = argv.includes('--unsigned');
    const keyFile = flag('--key') || process.env.YBTIANKE_RELEASE_KEY || DEFAULT_KEY;
    if (!file || !fs.existsSync(file) || !/^\d+\.\d+\.\d+$/.test(version)) {
        throw new Error('usage: node scripts/sign-release.js <installer.exe> --version x.y.z [--key <pem>] [--unsigned]');
    }
    if (path.basename(file) !== `Ybtianke-Setup-${version}.exe`) throw new Error('Installer filename must match the release version');
    if (!unsigned && process.platform !== 'win32') throw new Error('Windows is required for Authenticode verification');
    // Check before reading the private key, including when this CLI runs outside release.ps1.
    const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const sha256 = await sha256File(file);
    const thumbprint = unsigned ? '' : execFileSync(shell, ['-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'verify-publisher.ps1'),
        '-Installer', path.resolve(file)], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] }).trim();
    if ((!unsigned && !/^[A-F0-9]{40}$/.test(thumbprint)) || sha256 !== await sha256File(file)) throw new Error('Publisher or installer changed');
    const release = { platform: 'windows', version, file: path.basename(file), sha256 };
    const manifest = await sha256File(path.join(path.dirname(file), 'latest.yml'));
    const blockmap = await sha256File(file + '.blockmap');
    const key = crypto.createPrivateKey(fs.readFileSync(keyFile));
    release.signature = crypto.sign(null, Buffer.from(releaseMessage(release), 'utf8'), key).toString('base64');
    if (!signatureGood(release)) throw new Error('this key is not one the app trusts (backend/updates/signature.js TRUSTED)');
    // Old updater signatures predate the Authenticode check. Say separately what was checked (or that there is no certificate).
    const head = unsigned ? ['Ybtianke unsigned v1', releaseMessage(release)] : ['Ybtianke Authenticode v1', releaseMessage(release), thumbprint];
    const statement = [...head, manifest, blockmap].join('\n');
    const proof = crypto.sign(null, Buffer.from(statement), key).toString('base64');
    fs.writeFileSync(`${file}.publisher.json`, JSON.stringify(unsigned ? { unsigned: true, proof } : { thumbprint, proof }) + '\n');
    fs.writeFileSync(`${file}.sig`, `${release.signature}\n`);
    console.log(`signed ${release.file} ${version} sha256 ${release.sha256} → ${file}.sig`);
}

main(process.argv.slice(2)).catch((err) => { console.error(err.message); process.exit(1); });
