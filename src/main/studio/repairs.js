'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { ApiError } = require('../net/api');
const { NAME_RE, zipStem } = require('../shared/shots');
const { readJson, writeDurable } = require('./files');

// setup() also runs on demand during a download. Only recover after its owner has gone away.
const active = new Set();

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

/** Publish a complete repair ZIP and retain the original shot as a dated backup.
 * A failed unpack may have created new work. Never replace that directory on rollback. */
function stageReplacement(root, pkg, staged) {
    const name = path.basename(staged);
    if (!NAME_RE.test(pkg) || !validName(pkg, name)) throw new ApiError(422, 'not-a-shot');
    const jobs = path.join(root, 'jobs');
    const original = path.join(jobs, pkg);
    const target = path.join(jobs, name);
    if (fs.existsSync(target)) throw new ApiError(409, 'already-downloaded', name);
    const aside = path.join(root, 'previous-shots');
    fs.mkdirSync(aside, { recursive: true });
    const backup = path.join(aside, pkg + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8));
    const journal = backup + '.pending';
    writeDurable(journal, JSON.stringify({ pkg, name }));
    active.add(journal);
    function restore() {
        active.delete(journal);
        rollback(root, journal, pkg, name);
    }
    function commit() {
        active.delete(journal);
        fs.unlinkSync(journal);
    }
    try {
        fs.renameSync(original, backup);
        fs.renameSync(staged, target);
    } catch (e) {
        restore();
        throw e;
    }
    return { target, restore, commit };
}

module.exports = { stageReplacement, recoverRepairs };
