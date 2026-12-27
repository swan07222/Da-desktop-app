'use strict';

// Shots brought to this PC by hand, copied into Studio's jobs/ (studio.js add)

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { createHash } = require('crypto');
const { isLink, isDir, isFile, sha256File } = require('../shared/fsutil');
const { NAME_RE } = require('../shared/shots');
const { fileStamp, inside, readJson, same } = require('./files');
const { setZipsAside, replaceFolder } = require('./repairs');
const { StudioError, noShot } = require('./errors');

/** A shot's ZIP as a browser names a second download of it: "x-repair (1).zip", which Studio does not read as a repair */
const COPY_RE = /^([a-z0-9]+(?:_[a-z0-9]+)*-\d+(?:-repair)?) \(\d+\)(?=\.zip$)/i;

/** A ZIP named as its shot. Studio 0.8.4 takes the shot, and whether it is a repair, from exactly this name: it gets no mark */
const OF_SHOT_RE = /^([a-z0-9]+(?:_[a-z0-9]+)*-\d+)(?:-repair)?\.zip$/i;
/** Studio has unpacked this very file already */
const unpackedAlready = (jobs, name) => {
    const stamp = fileStamp(path.join(jobs, name));
    return stamp !== null && same(readJson(path.join(jobs, '.unpacked.json'), {})[name], stamp.slice(1));
};

/**
 * A shot folder's files, as Studio takes them (jobs.py shot_files): no links, no work/ → Map of "a/b" → path, in order. With the
 * reviewer's notes of an unpacked offline batch, which lie beside its shots in _review/<shot>/ (out of the ZIP itself Studio takes them the
 * same way, job_archive.py): without them a returned shot would go back as a first version
 */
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
    const files = new Map(out);
    const beside = path.join(path.dirname(dir), '_review');
    const notes = path.join(beside, path.basename(dir));
    if (isDir(notes) && !isLink(beside) && !isLink(notes)) {
        for (const n of fs.readdirSync(notes).sort()) {
            const p = path.join(notes, n);
            if (!isLink(p) && isFile(p) && !files.has(`review/${n}`)) files.set(`review/${n}`, p);
        }
    }
    return files;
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

/** The file a shot is begun from, in what came (shot.py start) */
const bringsBlend = (files) => [...files.keys()].some((r) => /^(?:start\.blend|model_3d\/[^/]+\.blend)$/i.test(r));

/**
 * A shot here has its video only (a website task brings no Blender file) and nobody has worked on it: the version that came, with its
 * Blender file, takes its place. The task it belongs to (work/site.json) stays with it; the old folder goes to previous-shots/
 */
async function complete(jobs, name, files) {
    const holder = path.join(jobs, `.complete-${name}`);
    await fsp.rm(holder, { recursive: true, force: true });
    try {
        const made = path.join(holder, name);
        await copyShot(files, made);
        const work = path.join(jobs, name, 'work');
        if (isDir(work) && !isLink(work)) await fsp.cp(work, path.join(made, 'work'), { recursive: true, preserveTimestamps: true });
        replaceFolder(path.dirname(jobs), name, made);
    } finally {
        await fsp.rm(holder, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
}

/** What a .blend begins with: as it is, or packed with zstd (Blender 3 and later) or gzip */
const BLEND_STARTS = [Buffer.from('BLENDER'), Buffer.from([0x28, 0xb5, 0x2f, 0xfd]), Buffer.from([0x1f, 0x8b])];
async function isBlend(file) {
    const f = await fsp.open(file, 'r');
    try {
        const { buffer, bytesRead } = await f.read(Buffer.alloc(7), 0, 7, 0);
        return BLEND_STARTS.some((s) => bytesRead >= s.length && buffer.subarray(0, s.length).equals(s));
    } finally { await f.close(); }
}

/**
 * The Blender file a shot is begun from, picked by the person: a copy of it, whole, as jobs/<shot>/start.blend. Only for a shot that
 * lacks one (lacks(name)); the file picked is not touched
 */
async function addBlend(jobs, name, file, lacks) {
    const folder = path.join(jobs, name);
    if (!isDir(folder) || isLink(folder)) throw noShot();
    const target = path.join(folder, 'start.blend');
    if (!lacks(name) || fs.existsSync(target)) throw new StudioError('has-blend', '这个镜头已经有 Blender 文件了。', 'This shot has its Blender file already.');
    const good = !isLink(file) && isFile(file) && await isBlend(file).catch((e) => {
        throw new StudioError('unreadable', '无法读取这个文件。它可能正在别的程序里打开：请先在那里关闭，再试一次。', 'This file could not be read. It may be open in another program: close it there, then try again.', String((e && e.message) || e));
    });
    if (!good) throw new StudioError('not-blend', '这不是 Blender 文件（.blend）。请重新选择。', 'This is not a Blender file (.blend). Choose another one.');
    const part = path.join(folder, '.start.blend.part');
    try {
        await fsp.copyFile(file, part);
        fs.renameSync(part, target);
    } catch (e) {
        await fsp.rm(part, { force: true }).catch(() => {});
        if (e && e.code === 'ENOSPC') throw new StudioError('disk-full', '磁盘空间不够。清理出空间后再试。', 'The disk is full. Free some space, then try again.');
        throw e;
    }
    if (!inside(folder, target)) throw noShot();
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
 * running(): Studio is open; unpack(): Studio's unpacking (studio.js) → the ZIPs it could not take; lacks(name): the shot here waits
 * for its Blender file (then the version that came takes its place)
 * A ZIP that can never be used (damaged, no shots in it) is not kept in jobs/: the person's own file is where it was, and errors says why.
 * Nothing here is written over: another version of a shot waits beside it (errors then has the words), and another ZIP of a
 * name already taken (every batch is called the same) gets a mark in its name (launcher.py _add_zip). One named as its shot keeps the name; the earlier ZIP, unpacked by then, goes to
 * previous-shots/
 * → { added: [names], there: [names], skipped: [names], errors: [{ zh, en, zip? | shot? }] }
 */
async function addShots(jobs, paths, { running, unpack, lacks = (/** @type {string} */ _name) => false, exclusive = (/** @type {() => Promise<any>} */ work) => work() }) {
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
    /** ZIPs copied into jobs/ by this very call */
    const copied = new Set();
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
            else if (lacks(name) && bringsBlend(files)) {
                await exclusive(() => complete(jobs, name, files));
                out.added.push(name);
            } else out.errors.push({ shot: name, ...await addVersion(jobs, name, files) });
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
                        out.errors.push(...await unpacked());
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
            copied.add(name);
            zips += 1;
        }
    }
    // Studio open: the ZIPs wait in jobs/ for Studio's own list to unpack them
    if (zips && running()) out.waiting = true;
    else if (zips) {
        const errors = await unpacked();
        for (const e of errors) {
            if (!e.own || !copied.has(e.zip) || e.passing || e.code === 'disk-full' || (e.conflicts || []).length) continue;
            out.added = out.added.filter((n) => n !== e.zip);
            await fsp.rm(path.join(jobs, e.zip), { force: true, maxRetries: 3 }).catch(() => {});
        }
        // a ZIP that was there before says so in the list, not here; what stopped all of them is said once
        const said = new Set();
        out.errors.push(...errors.filter((e) => (e.own ? copied.has(e.zip) : !said.has(e.en) && said.add(e.en))));
    }
    return out;

    /** Studio's unpacking → what it could not take. A shot of a ZIP that met one here without its Blender file takes its place first */
    async function unpacked() {
        const errors = await unpack();
        let done = 0;
        for (const e of errors) {
            const zip = path.join(jobs, path.basename(String(e.zip || '')));
            for (const name of (Array.isArray(e.conflicts) ? e.conflicts : []).filter((n) => NAME_RE.test(String(n)))) {
                if (!lacks(name) || !isFile(zip)) continue;
                // where Studio put the version that came (jobs.py import_zip: a folder named by the ZIP's sha256)
                const came = path.join(jobs, '.incoming', (await sha256File(zip)).slice(0, 16), name);
                const files = inside(jobs, came) && isDir(came) ? shotFiles(came) : new Map();
                if (!bringsBlend(files)) continue;
                await exclusive(() => complete(jobs, name, files));
                await fsp.rm(came, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
                done += 1;
            }
        }
        // (read once more: that ZIP and its shot are the same now)
        return done ? unpack() : errors;
    }
}

module.exports = { addShots, addBlend };
