// @ts-check
'use strict';

// What was built under dist/ before (scripts/release.ps1 asks before it builds):
//   node scripts/candidates.js check [version]   stops when that version, or a newer one, was built anywhere under dist/. Two
//                                                installers of one version cannot be told apart later: people who have the first
//                                                are never offered the second, and the files published are not the files checked
//   node scripts/candidates.js keep              dist/candidate, the build before this one, moves to a folder of its own
//                                                (dist/release-<version>, or dist/candidate-<version> when it was never signed),
//                                                where scripts/check-upgrade.js finds it again
// Nothing is deleted and no file is changed.

const fs = require('node:fs');
const path = require('node:path');
const { compareVersions } = require('../backend/shared/rules');

const INSTALLER = /^Ybtianke-Setup-(\d+\.\d+\.\d+)\.exe$/;
/** The program itself, thousands of files: no installer in there */
const SKIP = new Set(['win-unpacked', 'node_modules']);

/** Every installer under a folder: [{ version, file, signed }]. signed: it has its signature, so it may have been published */
function builtVersions(dir) {
    const found = [];
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return found; }
    for (const e of entries) {
        const file = path.join(dir, e.name);
        const named = INSTALLER.exec(e.name);
        if (e.isDirectory() && !SKIP.has(e.name)) found.push(...builtVersions(file));
        else if (named && e.isFile()) found.push({ version: named[1], file, signed: fs.existsSync(`${file}.sig`) });
    }
    return found;
}

/** May this version be built? '' or why not */
function refusal(dist, version) {
    const built = builtVersions(dist).filter((x) => compareVersions(x.version, version) >= 0).sort((a, b) => compareVersions(b.version, a.version));
    if (!built.length) return '';
    const same = built.find((x) => x.version === version);
    if (!same) return `${built[0].file} is newer than ${version}. Raise the version in package.json and package-lock.json.`;
    return `${version} was built before: ${same.file}. Raise the version in package.json and package-lock.json.`
        + (same.signed ? '' : ' (It is not signed, so it was never published. To build the same version again, remove it first.)');
}

/** The last build makes room for the next one → the folder it is in now, '' when there was none */
function keepCandidate(dist) {
    const from = path.join(dist, 'candidate');
    let names = [];
    try { names = fs.readdirSync(from); } catch (_) { return ''; }
    if (!names.length) return '';
    const built = builtVersions(from).sort((a, b) => compareVersions(b.version, a.version))[0];
    const name = built ? `${built.signed ? 'release' : 'candidate'}-${built.version}` : 'candidate-unfinished';
    let to = path.join(dist, name);
    for (let n = 2; fs.existsSync(to); n++) to = path.join(dist, `${name}-${n}`);
    fs.renameSync(from, to);
    return to;
}

module.exports = { builtVersions, keepCandidate, refusal };

if (require.main === module) {
    const dist = path.join(__dirname, '..', 'dist');
    const [what, version = require('../package.json').version] = process.argv.slice(2);
    try {
        if (what === 'check') {
            const why = refusal(dist, version);
            if (why) throw new Error(why);
            console.log(`${version} was not built before`);
        } else if (what === 'keep') {
            const to = keepCandidate(dist);
            console.log(to ? `The build before this one is kept in ${to}` : 'No build before this one');
        } else throw new Error('node scripts/candidates.js check [version] | keep');
    } catch (err) {
        console.error(String(err && err.code === 'EPERM' || err && err.code === 'EBUSY' ? `dist/candidate is in use: close what runs from it (${err.message})` : err && err.message || err));
        process.exitCode = 1;
    }
}
