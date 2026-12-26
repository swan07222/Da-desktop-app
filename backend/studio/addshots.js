'use strict';

// Shots brought to this PC by hand, copied into Studio's jobs/ (studio.js add)

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { createHash } = require('crypto');
const { isLink, isDir, isFile, sha256File } = require('../shared/fsutil');
const { NAME_RE } = require('../shared/shots');
const { fileStamp, readJson, same } = require('./files');
const { setZipsAside } = require('./repairs');

/** A shot's ZIP as a browser names a second download of it: "x-repair (1).zip", which Studio does not read as a repair */
const COPY_RE = /^([a-z0-9]+(?:_[a-z0-9]+)*-\d+(?:-repair)?) \(\d+\)(?=\.zip$)/i;

/** A ZIP named as its shot. Studio 0.8.4 takes the shot, and whether it is a repair, from exactly this name: it gets no mark */
const OF_SHOT_RE = /^([a-z0-9]+(?:_[a-z0-9]+)*-\d+)(?:-repair)?\.zip$/i;
/** Studio has unpacked this very file already */
const unpackedAlready = (jobs, name) => {
    const stamp = fileStamp(path.join(jobs, name));
    return stamp !== null && same(readJson(path.join(jobs, '.unpacked.json'), {})[name], stamp.slice(1));
};

/** A shot folder's files, as Studio takes them (jobs.py shot_files): no links, no work/ → Map of "a/b" → path, in order */
function shotFiles(dir) {
    const out = [];
    const walk = (at, rel) => {
        const names = fs.readdirSync(at, { withFileTypes: true }).sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1));
        for (const e of names) {
            const p = path.join(at, e.name);
            const r = rel ? `${rel}/${e.name}` : e.name;
            if (isLink(p) || r.toLowerCase() === 'work') continue;
            if (e.isDirectory()) walk(p, r);
            else if (e.isFile()) out.push([r, p]);
        }
    };
    walk(dir, '');
    return new Map(out);
}
const sameFile = async (a, b) => fs.statSync(a).size === fs.statSync(b).size && await sha256File(a) === await sha256File(b);

/** Every file that came is in the shot already, the same, and neither has a review the other lacks (launcher.py _same) */
async function sameShot(files, target) {
    if ([...files.keys()].some((r) => /^review\//i.test(r)) !== isDir(path.join(target, 'review'))) return false;
    for (const [rel, p] of files) {
        const here = path.join(target, rel);
        if (isLink(here) || !isFile(here) || !await sameFile(here, p)) return false;
    }
    return true;
}

/** Copy a shot's files whole or not at all */
async function copyShot(files, target) {
    const part = path.join(path.dirname(target), `.${path.basename(target)}.part`);
    await fsp.rm(part, { recursive: true, force: true });
    fs.mkdirSync(part, { recursive: true });
    for (const [rel, p] of files) {
        const to = path.join(part, rel);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        await fsp.cp(p, to, { force: false, errorOnExist: true, preserveTimestamps: true });
    }
    fs.renameSync(part, target);
}

/**
 * Another version of a shot that is here (returned with notes, or changed since): put where Studio keeps the versions it can
 * change to (launcher.py _add_folder, the same folder name), the shot here with its work left alone. → the words that say so
 */
async function addVersion(jobs, name, files) {
    const top = path.join(jobs, '.incoming');
    const listed = [];
    for (const [rel, p] of files) listed.push(`${rel} ${await sha256File(p)}`);
    const aside = path.join(top, createHash('sha256').update(listed.join('\n')).digest('hex').slice(0, 16));
    if (isLink(top) || isLink(aside)) return { zh: `${name}：镜头文件夹不能是链接。`, en: `${name}: a shot folder cannot be a link.` };
    if (!fs.existsSync(path.join(aside, name))) {
        fs.mkdirSync(aside, { recursive: true });
        await copyShot(files, path.join(aside, name));
    }
    // Studio changes only shots of no task itself (jobs.apply_revision)
    return isFile(path.join(jobs, name, 'work', 'site.json'))
        ? { zh: `${name} 的另一个版本来了，和这里的不同。你的工作没有改动。这个镜头属于网站任务：请在“任务”里重新获取它。`,
            en: `Another version of ${name} came, different from the one here. Your work was not changed. This shot belongs to a website task: get it again from Tasks.` }
        : { zh: `${name} 的另一个版本来了，和这里的不同。你的工作没有改动。要使用新版本，请在 Ybtianke Studio 里选择它。`,
            en: `Another version of ${name} came, different from the one here. Your work was not changed. To use the new one, choose it in Ybtianke Studio.` };
}

/**
 * Shots from a USB stick or a shared folder: shot folders (copied whole, but never their work/ folder: local state comes
 * from no one else), batch or shot ZIPs (copied into jobs/, Studio's unpacking then runs), or a folder holding those.
 * running(): Studio is open; unpack(): Studio's unpacking (studio.js) → the ZIPs it could not take
 * Nothing here is written over: another version of a shot waits beside it (errors then has the words), and another ZIP of a
 * name already taken (every batch is called the same) gets a mark in its name (launcher.py _add_zip). One named as its shot keeps the name; the earlier ZIP, unpacked by then, goes to
 * previous-shots/
 * → { added: [names], there: [names], skipped: [names], errors: [{ zh, en, zip? | shot? }] }
 */
async function addShots(jobs, paths, { running, unpack }) {
    fs.mkdirSync(jobs, { recursive: true });
    /** @type {{ added: string[], there: string[], skipped: string[], errors: any[], waiting?: boolean }} */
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
        let name = path.basename(p);
        if (kind === 'zip') name = name.replace(COPY_RE, '$1');
        let target = path.join(jobs, name);
        if (kind === 'dir') {
            const files = shotFiles(p);
            if (!fs.existsSync(target)) {
                await copyShot(files, target);
                out.added.push(name);
            } else if (await sameShot(files, target)) out.there.push(name);
            else out.errors.push({ shot: name, ...await addVersion(jobs, name, files) });
        } else {
            if (fs.existsSync(target)) {
                if (await sameFile(target, p)) { out.there.push(name); continue; }
                const its = OF_SHOT_RE.exec(name);
                if (its) {
                    // the one here is unpacked first, so neither is lost
                    if (!unpackedAlready(jobs, name)) {
                        if (running()) {
                            out.errors.push({ zip: name, zh: `另一个 ${name} 还在等 Studio 解压。请关闭 Ybtianke Studio，再添加一次。`,
                                en: `Another ${name} still waits for Studio to unpack it. Close Ybtianke Studio, then add this one again.` });
                            continue;
                        }
                        out.errors.push(...await unpack());
                    }
                    setZipsAside(path.dirname(jobs), its[1].toLowerCase(), [name]);
                } else name = `${path.parse(name).name}~${(await sha256File(p)).slice(0, 12)}${path.extname(name)}`;
                target = path.join(jobs, name);
                if (fs.existsSync(target)) { out.there.push(name); continue; }
            }
            const part = `${target}.part`;
            await fsp.copyFile(p, part);
            fs.renameSync(part, target);
            out.added.push(name);
            zips += 1;
        }
    }
    // Studio open: the ZIPs wait in jobs/ for Studio's own list to unpack them
    if (zips && running()) out.waiting = true;
    else if (zips) out.errors.push(...await unpack());
    return out;
}

module.exports = { addShots };
