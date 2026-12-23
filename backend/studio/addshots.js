'use strict';

// Shots brought to this PC by hand, copied into Studio's jobs/ (studio.js add)

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { isLink, isDir, isFile, sha256File } = require('../shared/fsutil');
const { NAME_RE } = require('../shared/shots');

/**
 * Shots from a USB stick or a shared folder: shot folders (copied whole, but never their work/ folder: local state comes
 * from no one else), batch or shot ZIPs (copied into jobs/, Studio's unpacking then runs), or a folder holding those.
 * running(): Studio is open; unpack(): Studio's unpacking (studio.js) → the ZIPs it could not take
 * → { added: [names], there: [names], skipped: [names] }
 */
async function addShots(jobs, paths, { running, unpack }) {
    fs.mkdirSync(jobs, { recursive: true });
    /** @type {{ added: string[], there: string[], skipped: string[], errors: string[], waiting?: boolean }} */
    const out = { added: [], there: [], skipped: [], errors: [] };
    /** @type {Array<[string, string]>} */
    const todo = [];
    for (const p of paths.map(String)) {
        if (isLink(p)) { out.skipped.push(path.basename(p)); continue; }
        if (isFile(p) && /\.zip$/i.test(p)) todo.push(['zip', p]);
        else if (isDir(p) && NAME_RE.test(path.basename(p))) todo.push(['dir', p]);
        else if (isDir(p)) {
            // a folder of shots (Model3D-jobs on a stick)
            const inner = fs.readdirSync(p).map((n) => path.join(p, n)).filter((q) => !isLink(q));
            const found = inner.filter((q) => (isDir(q) && NAME_RE.test(path.basename(q))) || (isFile(q) && /\.zip$/i.test(q)));
            if (!found.length) out.skipped.push(path.basename(p));
            for (const q of found) todo.push([isDir(q) ? 'dir' : 'zip', q]);
        } else out.skipped.push(path.basename(p));
    }
    let zips = 0;
    for (const [kind, p] of todo) {
        const name = path.basename(p);
        const target = path.join(jobs, name);
        if (kind === 'dir') {
            if (fs.existsSync(target)) { out.there.push(name); continue; }
            const part = path.join(jobs, `.${name}.part`);
            await fsp.rm(part, { recursive: true, force: true });
            await fsp.cp(p, part, {
                recursive: true, force: false, errorOnExist: true, preserveTimestamps: true,
                filter: (src) => {
                    const rel = path.relative(p, src).split(path.sep);
                    return !isLink(src) && !(rel[0] && rel[0].toLowerCase() === 'work');
                }
            });
            fs.renameSync(part, target);
            out.added.push(name);
        } else {
            if (fs.existsSync(target) && fs.statSync(target).size === fs.statSync(p).size && await sha256File(target) === await sha256File(p)) { out.there.push(name); continue; }
            const part = `${target}.part`;
            await fsp.copyFile(p, part);
            fs.renameSync(part, target);
            out.added.push(name);
            zips += 1;
        }
    }
    // Studio open: the ZIPs wait in jobs/ for Studio's own list to unpack them
    if (zips && running()) out.waiting = true;
    else if (zips) out.errors = await unpack();
    return out;
}

module.exports = { addShots };
