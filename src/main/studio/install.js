'use strict';

// Setting up Studio's app folder from the installer's copy (resources/studio/app): what to install (installPlan), Blender and
// FFmpeg copied beside the old ones and swapped in, and the parts Studio's own update replaces swapped by Studio's own
// update._replace (studio-helper.py swap), with this file's copy of it (swapParts) only for a Studio whose helper cannot.

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { readJson, safeParse, writeDurable, writeJsonAtomic, renameRetry, numbers, compareNumbers } = require('./files');

// what Studio's own update replaces (update.py FOLDERS and FILES; recovery.py NAMES): the version before goes to app/previous
const UPDATE_NAMES = ['addon', 'skills', 'scripts', 'sample', 'guide', 'studio.py', 'version.json', 'SOURCES.txt'];
const NOT_SHIPPED = /^(settings|previous)(\/|$)|^\.update-|(^|\/)__pycache__(\/|$)/;
const BIG = ['blender', 'ffmpeg'];
/** What the app last copied of Blender and FFmpeg (an update of Studio never brings them, so its version.json may not say) */
const BIG_FILE = path.join('settings', 'bundled.json');

/** recovery.py NAMES of a Studio app folder, read from its own file (this file's list when it cannot be read) */
function updateNames(appDir) {
    try {
        const text = fs.readFileSync(path.join(appDir, 'addon', 'model3d_studio', 'recovery.py'), 'utf8');
        const m = /^NAMES\s*=\s*\(([^)]*)\)/m.exec(text);
        const names = m ? [...m[1].matchAll(/'([^']+)'|"([^"]+)"/g)].map((x) => x[1] || x[2]) : [];
        if (names.length && names.every((n) => /^[A-Za-z0-9_.-]+$/.test(n))) return names;
    } catch (_) { /* below */ }
    return UPDATE_NAMES;
}

/**
 * What to install from the installer's version.json (want) over the installed one (have, null when none or unreadable); big:
 * the Blender / FFmpeg pins last copied. Studio's parts only when there are none or the installer's are newer (an update
 * Studio installed itself is never taken back); Blender and FFmpeg when their pins differ. null: nothing to do
 */
function installPlan(have, want, big = null) {
    if (!want) return null;
    const parts = !have || compareNumbers(numbers(want.tool), numbers(have.tool)) > 0;
    const pins = big || have || {};
    const differs = (k) => String(pins[k] || '') !== String(want[k] || '');
    const blender = !have || differs('blender');
    const ffmpeg = !have || differs('ffmpeg') || differs('ffmpeg_build');
    return parts || blender || ffmpeg ? { parts, blender, ffmpeg } : null;
}

/** The journal Studio's recover.py reads, on the disk before each rename (recovery.py record) */
const recordJournal = (app, moves, committed = false) => writeDurable(path.join(app, '.update-journal'), JSON.stringify({ moves, committed }));

/**
 * update.py _replace, for a Studio whose helper has no swap: old parts → .update-old → previous, new parts in; every rename
 * in .update-journal first. On a failure every move is undone in reverse; the journal goes only when all of them were, so
 * Studio's recover.py can still finish the rest
 */
function swapParts(app, staging, names = UPDATE_NAMES, rename = renameRetry) {
    const journal = path.join(app, '.update-journal');
    const undo = path.join(app, '.update-old');
    const previous = path.join(app, 'previous');
    const spare = path.join(app, '.update-spare');
    if (fs.existsSync(journal) || fs.existsSync(undo) || fs.existsSync(spare)) {
        throw Object.assign(new Error('interrupted'), { code: 'interrupted' });
    }
    const moved = [];
    const rel = (p) => path.relative(app, p).split(path.sep).join('/');
    const move = (from, to) => {
        if (!fs.existsSync(from)) return;
        moved.push([rel(from), rel(to)]);
        recordJournal(app, moved);
        rename(from, to);
    };
    try {
        recordJournal(app, moved);
        fs.mkdirSync(undo);
        for (const n of names) move(path.join(app, n), path.join(undo, n));
        for (const n of names) move(path.join(staging, n), path.join(app, n));
        move(previous, spare);
        move(undo, previous);
        recordJournal(app, moved, true);
    } catch (err) {
        // back, in reverse order, as recovery.py does
        let undone = true;
        for (const [a, b] of [...moved].reverse()) {
            const from = path.join(app, b);
            const to = path.join(app, a);
            try { if (fs.existsSync(from) && !fs.existsSync(to)) rename(from, to); } catch (_) { undone = false; }
            if (fs.existsSync(from) && !fs.existsSync(to)) undone = false;
        }
        try { if (fs.readdirSync(undo).length === 0) fs.rmdirSync(undo); } catch (_) { /* gone */ }
        if (undone) { try { fs.rmSync(journal, { force: true }); } catch (_) { /* recover.py */ } }
        throw Object.assign(err, { undone });
    }
    fs.rmSync(spare, { recursive: true, force: true });
    fs.rmSync(staging, { recursive: true, force: true });
    fs.rmSync(journal, { force: true });
}

/** A folder or file of the installer copied beside the old one, then swapped in (the old one back when that fails) */
async function copyBeside(from, to, filter) {
    const fresh = path.join(path.dirname(to), `.update-big-${path.basename(to)}`);
    const old = path.join(path.dirname(to), `.update-big-old-${path.basename(to)}`);
    await fsp.rm(fresh, { recursive: true, force: true });
    await fsp.rm(old, { recursive: true, force: true });
    await fsp.cp(from, fresh, { recursive: true, filter, errorOnExist: false, force: true, preserveTimestamps: true });
    const had = fs.existsSync(to);
    if (had) renameRetry(to, old);
    try {
        renameRetry(fresh, to);
    } catch (e) {
        if (had) { try { renameRetry(old, to); } catch (_) { /* both kept on the disk */ } }
        throw e;
    }
    await fsp.rm(old, { recursive: true, force: true }).catch(() => {});
}

/**
 * Install from source into app by plan. swap(staging): Studio's own swap (studio-helper.py swap) → { ok, code, zh, en } or a
 * rejection when the helper could not run. → { changed, from, to }
 */
async function install({ source, app, had, wants, plan, progress = () => {}, swap = null }) {
    const names = updateNames(source);
    const entries = fs.readdirSync(source).filter((n) => !NOT_SHIPPED.test(n));
    let files = 0;
    const filter = (src) => {
        const rel = path.relative(source, src).split(path.sep).join('/');
        if (rel && NOT_SHIPPED.test(rel)) return false;
        files += 1;
        if (files % 200 === 0) progress(files);
        return true;
    };
    // 1. what an update never brings (Blender, FFmpeg, recover.py …): Blender and FFmpeg when their pins differ or they are
    // missing; the small rest with Studio's parts
    for (const name of entries.filter((n) => !names.includes(n))) {
        const there = fs.existsSync(path.join(app, name));
        const want = BIG.includes(name) ? plan[name] || !there : plan.parts || !there;
        if (want) await copyBeside(path.join(source, name), path.join(app, name), filter);
    }
    if (plan.blender || plan.ffmpeg) writeJsonAtomic(path.join(app, BIG_FILE), { blender: wants.blender || '', ffmpeg: wants.ffmpeg || '', ffmpeg_build: wants.ffmpeg_build || '' });
    // 2. the parts Studio's own update replaces, swapped the way it swaps them (update.py _replace, with its journal, so
    // Studio's recover.py can finish or undo a swap that was cut off); version.json comes last
    if (plan.parts) {
        const staging = path.join(app, '.update-new');
        await fsp.rm(staging, { recursive: true, force: true });
        for (const name of names) {
            if (entries.includes(name)) await fsp.cp(path.join(source, name), path.join(staging, name), { recursive: true, filter, errorOnExist: false, force: true, preserveTimestamps: true });
        }
        if (!had) {
            for (const name of names) {
                if (!fs.existsSync(path.join(staging, name))) continue;
                await fsp.rm(path.join(app, name), { recursive: true, force: true });
                renameRetry(path.join(staging, name), path.join(app, name));
            }
            await fsp.rm(staging, { recursive: true, force: true });
        } else {
            await swapIn(app, staging, names, swap);
        }
    }
    progress(files);
    return { changed: true, from: had ? String(had.tool || '') : '', to: String(wants.tool || '') };
}

const swapError = (code, details = '', zh = '', en = '') => Object.assign(new Error(en || code), {
    code,
    zh: zh || (code === 'interrupted' ? '检测到中断的更新。请先打开一次 Ybtianke Studio。' : 'Studio 更新没有完成，原来的版本保留着。请关闭 Ybtianke Studio 后重新打开本应用。'),
    en: en || (code === 'interrupted' ? 'An interrupted Studio update needs recovery: open Ybtianke Studio once first.' : 'The Studio update did not finish; the version before is kept. Close Ybtianke Studio and open the app again.'),
    details
});

/** Studio's own swap when its helper can; this file's copy only when the helper could not run at all and left no journal */
async function swapIn(app, staging, names, swap) {
    if (swap) {
        let r = null;
        try { r = await swap(staging); } catch (e) { r = { ok: false, code: 'no-helper', details: String(e && (e.details || e.message) || e) }; }
        if (r && r.ok) { await fsp.rm(staging, { recursive: true, force: true }).catch(() => {}); return; }
        const started = fs.existsSync(path.join(app, '.update-journal'));
        if (!(r && (r.code === 'no-swap' || r.code === 'no-helper')) || started) throw swapError(started ? 'interrupted' : 'swap', String((r && r.details) || ''), r && r.zh, r && r.en);
    }
    try {
        swapParts(app, staging, names);
    } catch (e) {
        throw swapError(e.code === 'interrupted' ? 'interrupted' : 'swap', String(e.message || e));
    }
}

/** The installed version.json (null when there is none or it cannot be read) and the Blender / FFmpeg pins last copied */
function installed(app) {
    let text = '';
    try { text = fs.readFileSync(path.join(app, 'version.json'), 'utf8'); } catch (_) { text = ''; }
    const have = text ? safeParse(text) : null;
    return { have: have && typeof have === 'object' ? have : null, big: readJson(path.join(app, BIG_FILE)) };
}

module.exports = { UPDATE_NAMES, NOT_SHIPPED, updateNames, installPlan, swapParts, recordJournal, install, installed };
