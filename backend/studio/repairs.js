'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { ApiError } = require('../net/api');
const { NAME_RE, zipStem } = require('../shared/shots');
const { readJson, renameRetry, writeDurable } = require('./files');

// setup() also runs on demand during a download. Only recover after its owner has gone away.
const active = new Set();
/** Each repair is downloaded into a fresh folder here, so a file left by an earlier try never changes its name */
const INCOMING = 'incoming-repairs';
const downloads = new Set();

/** The name Studio reads as a repair; "x-repair (1).zip" is not one to it: that shot would be sent back as a first version */
const repairZip = (pkg) => `${pkg}-repair.zip`;

/** The ZIPs of a shot in jobs/, under every name one can have there: "(1)" of a second download, "~<hash>" of another copy */
function zipsOf(jobs, pkg) {
    if (!NAME_RE.test(pkg)) return [];
    const its = new RegExp(`^${pkg}(?:-repair)?(?:~[0-9a-f]{12})?(?: \\(\\d+\\))?\\.zip$`, 'i');
    try { return fs.readdirSync(jobs).filter((n) => its.test(n) && fs.lstatSync(path.join(jobs, n)).isFile()); } catch (_) { return []; }
}

/** A fresh folder for one repair's download: { dir, remove() } */
function downloadFolder(root) {
    const dir = path.join(root, INCOMING, randomUUID().replace(/-/g, '').slice(0, 16));
    fs.mkdirSync(dir, { recursive: true });
    downloads.add(dir);
    return {
        dir,
        remove() {
            downloads.delete(dir);
            try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch (_) { /* swept at the next start */ }
        }
    };
}

/** Download folders whose app was ended half way: only the folders made above, never another file there */
function sweepDownloads(root) {
    let names = [];
    try { names = fs.readdirSync(path.join(root, INCOMING)); } catch (_) { return; }
    for (const n of names) {
        const dir = path.join(root, INCOMING, n);
        if (/^[0-9a-f]{16}$/.test(n) && !downloads.has(dir)) try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* next time */ }
    }
}

/** Where a shot, or a ZIP of it, is kept when another takes its place */
function asideName(root, pkg) {
    const aside = path.join(root, 'previous-shots');
    fs.mkdirSync(aside, { recursive: true });
    return path.join(aside, pkg + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8));
}

/** ZIPs of jobs/ moved to previous-shots/ (they may have come by USB: kept, never deleted) */
function setZipsAside(root, pkg, names) {
    if (!names.length) return;
    const to = asideName(root, pkg);
    names.forEach((n, i) => renameRetry(path.join(root, 'jobs', n), `${to}.old${i + 1}.zip`));
}
const repairZipsOf = (root, pkg) => zipsOf(path.join(root, 'jobs'), pkg).filter((n) => n.toLowerCase().startsWith(`${pkg}-repair`));

function rollback(root, journal, pkg, name) {
    const original = path.join(root, 'jobs', pkg);
    const backup = journal.slice(0, -'.pending'.length);
    const target = path.join(root, 'jobs', name);
    if (!fs.existsSync(original)) {
        if (!fs.existsSync(backup)) throw new Error('Missing original shot ' + pkg);
        if (fs.existsSync(target)) {
            const failed = backup + '.failed.zip';
            if (fs.existsSync(failed)) throw new Error('Conflicting repair archives for ' + pkg);
            fs.renameSync(target, failed);
        }
        fs.renameSync(backup, original);
    }
    fs.unlinkSync(journal);
}

function recoverRepairs(root) {
    sweepDownloads(root);
    const aside = path.join(root, 'previous-shots');
    if (!fs.existsSync(aside)) return;
    for (const entry of fs.readdirSync(aside)) {
        const journal = path.join(aside, entry);
        if (!entry.endsWith('.pending') || active.has(journal)) continue;
        const { pkg, name } = readJson(journal) || {};
        if (typeof pkg !== 'string' || !NAME_RE.test(pkg) || typeof name !== 'string'
            || !validName(pkg, name) || !entry.startsWith(pkg + '-') || !/^[a-z0-9_TZ-]+\.pending$/.test(entry)) continue;
        rollback(root, journal, pkg, name);
    }
}

function validName(pkg, name) {
    return /^[a-z0-9_-]+(?: \(\d+\))?\.zip$/i.test(name) && zipStem(name) === pkg;
}

/** Publish a complete repair ZIP and retain the original shot as a dated backup (backup: its folder in previous-shots/).
 * A failed unpack may have created new work. Never replace that directory on rollback, unless the caller knows it only just
 * came out of this ZIP (restore({ made: true })): it is then moved aside too, never deleted.
 * name: the ZIP's name in jobs/. Repair ZIPs left there by earlier tries are moved aside first */
function stageReplacement(root, pkg, staged, name = path.basename(staged)) {
    if (!NAME_RE.test(pkg) || !validName(pkg, name)) throw new ApiError(422, 'not-a-shot');
    const jobs = path.join(root, 'jobs');
    const original = path.join(jobs, pkg);
    const target = path.join(jobs, name);
    const backup = asideName(root, pkg);
    const journal = backup + '.pending';
    writeDurable(journal, JSON.stringify({ pkg, name }));
    active.add(journal);
    function restore({ made = false } = {}) {
        active.delete(journal);
        if (made && fs.existsSync(original) && fs.existsSync(backup)) renameRetry(original, backup + '.failed');
        rollback(root, journal, pkg, name);
    }
    function commit() {
        active.delete(journal);
        fs.unlinkSync(journal);
    }
    try {
        renameRetry(original, backup);
        setZipsAside(root, pkg, [...new Set([...repairZipsOf(root, pkg), ...(fs.existsSync(target) ? [name] : [])])]);
        renameRetry(staged, target);
    } catch (e) {
        restore();
        throw e;
    }
    return { target, backup, restore, commit };
}

/**
 * The folder `made` (whole, on this disk) in the place of the shot here, which is kept in previous-shots/. A cut between the two
 * moves is undone at the next start (recoverRepairs) → where the old one is
 */
function replaceFolder(root, pkg, made) {
    if (!NAME_RE.test(pkg)) throw new ApiError(422, 'not-a-shot');
    const here = path.join(root, 'jobs', pkg);
    const backup = asideName(root, pkg);
    const journal = backup + '.pending';
    writeDurable(journal, JSON.stringify({ pkg, name: `${pkg}.zip` }));
    active.add(journal);
    try {
        renameRetry(here, backup);
        try { renameRetry(made, here); } catch (e) { renameRetry(backup, here); throw e; }
        fs.unlinkSync(journal);
    } finally {
        active.delete(journal);
        if (fs.existsSync(here)) fs.rmSync(journal, { force: true });
    }
    return backup;
}

/** A repair of a shot that is not here: its ZIP into jobs/ under the one name Studio reads as a repair → its path */
function placeRepair(root, pkg, staged) {
    const target = path.join(root, 'jobs', repairZip(pkg));
    setZipsAside(root, pkg, repairZipsOf(root, pkg));
    renameRetry(staged, target);
    return target;
}

module.exports = { stageReplacement, replaceFolder, placeRepair, recoverRepairs, downloadFolder, setZipsAside, zipsOf, repairZip };
