'use strict';

// A task's shot between the site and Studio, end to end on a temporary folder: a returned shot replacing the old copy, Studio
// open meanwhile (however it was started), the transfer queue, shots added by hand, "download all" and the upload mark.
// Studio's unpacking is a stand-in that keeps its rule for ZIP names: only <shot>-repair.zip is a repair.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createStudio } = require('../backend/studio/studio');
const { createBlenderCheck } = require('../backend/studio/blendercheck');
const { createWorkFlow } = require('../backend/work/workflow');
const { createTransfers } = require('../backend/transfers/transfers');
const { ApiError } = require('../backend/net/api');
const { need, str, said } = require('../backend/shared/helpers');
const { answerOf: until, handlers } = require('./kit');

const PKG = 'p1_t001-1';
const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');

/** What a shot folder holds; work: the text of its scene, null for none */
function shot(root, pkg, { work = null, site = null, fix = false } = {}) {
    const f = path.join(root, 'jobs', pkg);
    fs.mkdirSync(path.join(f, 'target'), { recursive: true });
    fs.writeFileSync(path.join(f, 'target', 'original.mp4'), 'video');
    fs.writeFileSync(path.join(f, 'start.blend'), 'start');
    if (fix) fs.mkdirSync(path.join(f, 'review'));
    if (work !== null || site) fs.mkdirSync(path.join(f, 'work'), { recursive: true });
    if (work !== null) fs.writeFileSync(path.join(f, 'work', `${pkg}.blend`), work);
    if (site) fs.writeFileSync(path.join(f, 'work', 'site.json'), JSON.stringify(site));
    return f;
}

function world(t, { row = {}, max = 2 } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d flow '));
    t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
    fs.mkdirSync(path.join(root, 'app', 'settings'), { recursive: true });
    fs.mkdirSync(path.join(root, 'app', 'blender', '5.3', 'python', 'bin'), { recursive: true });
    for (const f of ['blender.exe', '5.3/python/bin/python.exe']) fs.writeFileSync(path.join(root, 'app', 'blender', f), '');
    fs.writeFileSync(path.join(root, 'app', 'version.json'), JSON.stringify({ tool: '0.8.4', qc: '0.9.7', blender: '5.3.0' }));
    for (const d of ['jobs', 'finished', 'tmp']) fs.mkdirSync(path.join(root, d));
    const w = { root, pid: 0, sent: [], notes: [], helped: [], onDownload: () => {}, refuse: () => false, asRepair: true, zipPkg: PKG };
    // the ZIPs here are only { "pkg": … }; one is unpacked once, by its size and time, as Studio does
    const unpack = () => {
        const jobs = path.join(root, 'jobs');
        const seen = path.join(jobs, '.unpacked.json');
        const done = fs.existsSync(seen) ? JSON.parse(fs.readFileSync(seen)) : {};
        const unpacked = {};
        for (const n of fs.readdirSync(jobs).filter((x) => /\.zip$/i.test(x)).sort()) {
            const s = fs.statSync(path.join(jobs, n));
            if (done[n]) continue;
            const { pkg } = JSON.parse(fs.readFileSync(path.join(jobs, n)));
            const repair = w.asRepair && /-repair(?:~[0-9a-f]{12})?\.zip$/i.test(n);
            if (!fs.existsSync(path.join(jobs, pkg))) shot(root, pkg, { fix: repair });
            unpacked[n] = [pkg];
            done[n] = [s.size, Number(s.mtimeMs)];
        }
        fs.writeFileSync(seen, JSON.stringify(done));
        return { ok: true, jobs: [], unpacked, errors: [] };
    };
    const run = async (_py, args) => {
        const at = args.indexOf(root);
        const command = args.slice(at + 1);
        w.helped.push(command);
        return { code: 0, stdout: `${JSON.stringify(command[0] === 'unpack' ? unpack() : { ok: true })}\n`, stderr: '' };
    };
    w.kept = { studioPid: 0 };
    w.spawned = 0;
    w.studio = createStudio({
        root, run, spawn: () => { w.spawned += 1; throw new Error('a second Blender'); },
        keep: { get: () => w.pid, set: (_k, v) => { w.pid = v; }, isBlender: () => true }
    });
    const ses = w.session = new AbortController();
    w.row = { state: 'fix', pkg: PKG, zip: `${PKG}-repair.zip`, claim: 'mine', code: 'T001', ...row };
    const api = {
        sessionSignal: () => ses.signal, account: () => ({ id: 'a', orgId: 'g' }), page: async () => ({ props: { rows: w.rows || [] } }),
        get: async (p) => {
            const id = /\/tasks\/([^/]+)/.exec(p)[1];
            if (p.endsWith('/row')) return { ...w.row, ...(w.rowOf ? w.rowOf(id) : {}) };
            if (w.refuse(id)) throw said(403, 'not-allowed', '不可以', 'You may not');
            return { ok: true };
        },
        authed: async (p) => {
            await w.onDownload(p);
            const body = JSON.stringify({ pkg: w.zipOf ? w.zipOf(p) : w.zipPkg });
            return new Response(body, { status: 200, headers: { 'content-length': String(body.length), 'x-m3d-version': 'v1' } });
        }
    };
    w.list = createTransfers({ max });
    t.after(() => w.list.reset());
    const ctx = w.ctx = {
        api, studio: w.studio, studioRoot: root, send: (...a) => w.sent.push(a), lang: () => 'en', T: () => ({ toStudio: 'in', toStudioFailed: 'failed' }),
        openShot: async () => ({ started: false }), transferList: w.list, transferNote: (...a) => w.notes.push(a), need, str, said,
        transferStart: (kind, name, extra = {}, again = null) => w.list.start(kind, name, extra, { again }), startUpload: (...a) => { w.upload = a; return { id: 'up' }; }
    };
    Object.assign(ctx, createWorkFlow(ctx));
    w.jobs = () => fs.readdirSync(path.join(root, 'jobs')).filter((n) => !n.startsWith('.')).sort();
    w.now = (pkg) => fs.writeFileSync(path.join(root, 'app', 'settings', 'now.json'), JSON.stringify({ package: pkg, step: 'work' }));
    w.end = async (id) => { await until(() => !['queued', 'running', 'retry'].includes(w.list.get(id).info.state)); return w.list.get(id).info; };
    w.get = async (id = 't1') => w.end((await ctx.toStudio(id, 'x.zip', 'T001')).id);
    w.shot = (pkg = PKG) => w.studio.list().shots.find((x) => x.package === pkg);
    w.incoming = () => { try { return fs.readdirSync(path.join(root, 'incoming-repairs')); } catch (_) { return []; } };
    return w;
}
const SITE = { taskId: 't1', org: 'g', code: 'T001', downloadedAt: '2026-01-01T00:00:00.000Z' };

test('a returned shot opened in Studio while its repair comes: it waits, then goes in as a repair, and the old work is named', async (t) => {
    const w = world(t);
    const f = shot(w.root, PKG, { work: 'MY WORK', site: SITE });
    w.onDownload = () => { w.pid = process.pid; w.now(PKG); };
    const { id } = await w.ctx.toStudio('t1', 'x.zip', 'T001');
    await until(() => /Close|closed/.test(w.list.get(id).info.text));
    assert.equal(fs.readFileSync(path.join(f, 'work', `${PKG}.blend`), 'utf8'), 'MY WORK', 'the open copy is not touched');
    w.pid = 0;
    const end = await w.end(id);
    assert.equal(end.state, 'done', end.text);
    assert.equal(w.shot().fix, true);
    assert.deepEqual(w.jobs(), [PKG, `${PKG}-repair.zip`]);
    assert.equal(fs.readFileSync(path.join(end.setAside, 'work', `${PKG}.blend`), 'utf8'), 'MY WORK');
    assert.ok(end.text.includes(end.setAside), 'told where the work is');
    assert.deepEqual(w.incoming(), []);
});

test('a returned shot that is open in Studio is said before anything is downloaded', async (t) => {
    const w = world(t);
    shot(w.root, PKG, { work: 'MY WORK', site: SITE });
    w.pid = process.pid;
    w.now(PKG);
    let asked = 0;
    w.onDownload = () => { asked += 1; };
    await assert.rejects(w.ctx.toStudio('t1', 'x.zip', 'T001'), (e) => e.code === 'studio-open' && Boolean(e.zh) && Boolean(e.en));
    assert.equal(asked, 0);
});

test('repair ZIPs left in jobs/ by earlier tries never change the new one\'s name, and are kept', async (t) => {
    const w = world(t);
    for (const n of [`${PKG}-repair.zip`, `${PKG}-repair (1).zip`]) fs.writeFileSync(path.join(w.root, 'jobs', n), JSON.stringify({ pkg: PKG, n }));
    fs.writeFileSync(path.join(w.root, 'jobs', '.unpacked.json'), JSON.stringify({ [`${PKG}-repair.zip`]: [1, 1], [`${PKG}-repair (1).zip`]: [1, 1] }));
    // .unpacked.json names them by name in this stand-in: the new file of the same name is new to Studio
    w.onDownload = () => fs.rmSync(path.join(w.root, 'jobs', '.unpacked.json'));
    const end = await w.get();
    assert.equal(end.state, 'done', end.text);
    assert.equal(w.shot().fix, true);
    assert.deepEqual(w.jobs(), [PKG, `${PKG}-repair.zip`]);
    assert.equal(fs.readdirSync(path.join(w.root, 'previous-shots')).filter((n) => /\.old\d\.zip$/.test(n)).length, 2);
});

test('the bad copy an earlier version made of a repair ("x-repair (1).zip") becomes one, with the work in it kept', async (t) => {
    const w = world(t);
    const f = shot(w.root, PKG, { work: 'MY FIX', site: { ...SITE, mode: 'fix' } });
    fs.writeFileSync(path.join(w.root, 'jobs', `${PKG}-repair (1).zip`), '{}');
    assert.equal(w.shot().fix, false);
    assert.equal((await w.get()).state, 'done');
    assert.equal(w.shot().fix, true);
    assert.equal(fs.readFileSync(path.join(f, 'work', `${PKG}.blend`), 'utf8'), 'MY FIX');
});

test('a repair Studio does not take as one, and a ZIP of another shot: the old copy is put back, with words in both languages', async (t) => {
    for (const change of [{ asRepair: false }, { zipPkg: 'p1_t009-1' }]) {
        const w = Object.assign(world(t), change);
        const f = shot(w.root, PKG, { work: 'MY WORK', site: SITE });
        const end = await w.get();
        assert.equal(end.state, 'failed');
        assert.match(end.hint.en, /Studio did not take|another shot/);
        assert.match(end.hint.zh, /没有被 Studio 认作|另一个镜头/);
        assert.equal(end.text, '', 'said once');
        assert.equal(fs.readFileSync(path.join(f, 'work', `${PKG}.blend`), 'utf8'), 'MY WORK');
        assert.equal(w.studio.siteOf(PKG).taskId, 't1');
        assert.ok(!fs.readdirSync(path.join(w.root, 'previous-shots')).some((n) => n.endsWith('.pending')));
        assert.deepEqual(w.incoming(), []);
        // tried again: nothing left over stands in the way
        Object.assign(w, { asRepair: true, zipPkg: PKG });
        fs.rmSync(path.join(w.root, 'jobs', '.unpacked.json'), { force: true });
        assert.equal((await w.get()).state, 'done');
        assert.equal(w.shot().fix, true);
    }
});

test('Studio opened just as a repair turns out to be no use: the old copy cannot go back under it, so it is said where it is', async (t) => {
    const w = world(t);
    shot(w.root, PKG, { work: 'MY WORK', site: SITE });
    w.asRepair = false;
    const { unpackNow } = w.studio;
    w.studio.unpackNow = async (...a) => { const out = await unpackNow(...a); w.pid = process.pid; return out; };
    const end = await w.get();
    assert.equal(end.state, 'failed');
    assert.match(end.hint.en, /^Your earlier copy could not be put back\. It is kept in: /);
    assert.match(end.hint.zh, /^没能把你原来的副本放回去。它保留在：/);
    const kept = end.hint.en.split('kept in: ')[1];
    assert.equal(fs.readFileSync(path.join(kept, 'work', `${PKG}.blend`), 'utf8'), 'MY WORK');
});

test('stopping a repair, or one the site breaks off, leaves no file behind and the old copy in place', async (t) => {
    const w = world(t);
    shot(w.root, PKG, { work: 'MY WORK', site: SITE });
    w.onDownload = () => { w.pid = process.pid; w.now('p1_t005-1'); };
    const { id } = await w.ctx.toStudio('t1', 'x.zip', 'T001');
    await until(() => /closed/.test(w.list.get(id).info.text));
    w.list.cancel(id);
    assert.equal((await w.end(id)).state, 'stopped');
    w.pid = 0;
    w.onDownload = () => { throw new ApiError(403, 'x', 'no'); };
    assert.equal((await w.get()).state, 'failed');
    assert.deepEqual(w.incoming(), []);
    assert.deepEqual(w.jobs(), [PKG]);
    assert.equal(w.shot().fix, false);
});

test('Remove takes every ZIP of the shot along, no other shot\'s', async (t) => {
    const w = world(t);
    shot(w.root, PKG);
    const its = [`${PKG}.zip`, `${PKG}-repair.zip`, `${PKG}-repair (2).zip`, `${PKG}-repair~0123456789ab.zip`];
    for (const n of [...its, `${PKG}0.zip`, `x_${PKG}.zip`]) fs.writeFileSync(path.join(w.root, 'jobs', n), 'z');
    const trash = [];
    const h = handlers('../backend/handlers/studio.js', w.ctx, { dialog: {}, shell: { trashItem: async (p) => { trash.push(path.basename(p)); } } });
    await h['studio.remove'](PKG);
    assert.deepEqual(trash.sort(), [PKG, ...its].sort());
});

test('a Blender Studio\'s own window or a person started counts as open: no second one, no changes to jobs/', async (t) => {
    const w = world(t);
    const pidFile = path.join(w.root, 'app', 'settings', 'blender-pid.json');
    const beat = path.join(w.root, 'tmp', 'studio-status.json');
    shot(w.root, PKG);
    assert.equal(w.studio.running(), false);
    for (const file of [pidFile, beat]) {
        fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
        assert.equal(w.studio.running(), true, path.basename(file));
        assert.equal(w.studio.pid(), process.pid);
        assert.deepEqual(await w.studio.open(PKG), { started: false });
        assert.equal((await w.studio.unpackNow()).code, 'studio-open');
        // from before Windows started: that number is another program's now
        const old = new Date(Date.now() - os.uptime() * 1000 - 3600e3);
        fs.utimesSync(file, old, old);
        assert.equal(w.studio.running(), false);
        fs.rmSync(file);
    }
    assert.equal(w.spawned, 0);
});

test('force close asks Windows first and never ends a program that is not Blender', { skip: process.platform !== 'win32' && 'Windows' }, async (t) => {
    const w = world(t);
    const { spawn } = require('child_process');
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    t.after(() => other.kill());
    fs.writeFileSync(path.join(w.root, 'app', 'settings', 'blender-pid.json'), JSON.stringify({ pid: other.pid }));
    let changed = 0;
    const isBlender = createBlenderCheck(() => { changed += 1; });
    const studio = createStudio({ root: w.root, keep: { get: () => 0, set: () => {}, isBlender } });
    assert.deepEqual([studio.running(), studio.unsure()], [true, true], 'taken for Studio until Windows says what it is, and that is known to be a guess');
    assert.equal(await studio.forceClose(), false);
    assert.equal(other.exitCode, null);
    assert.doesNotThrow(() => process.kill(other.pid, 0), 'still running');
    await until(() => !studio.running());
    assert.deepEqual([changed, studio.unsure()], [1, false]);
});

test('downloads that wait for Studio to close leave their places to others, still count as busy and can be stopped', async (t) => {
    const w = world(t, { row: { state: 'todo' } });
    w.rowOf = (id) => ({ pkg: `p1_t00${id[1]}-1`, zip: `p1_t00${id[1]}-1.zip` });
    w.zipOf = (p) => `p1_t00${/\/tasks\/t(\d)/.exec(p)[1]}-1`;
    w.pid = process.pid;
    const ids = [];
    for (const id of ['t1', 't2']) ids.push((await w.ctx.toStudio(id, 'x.zip', '')).id);
    await until(() => ids.every((id) => w.list.get(id).info.text));
    const up = w.list.start('up', 'finished.zip');
    let ran = false;
    up.run(async () => { ran = true; }).then(() => { up.update({ state: 'done' }); up.done(); });
    await until(() => ran);
    assert.equal(w.list.busy(), true);
    assert.deepEqual(ids.map((id) => w.list.get(id).info.state), ['running', 'running']);
    w.list.cancel(ids[0]);
    assert.equal((await w.end(ids[0])).state, 'stopped');
    assert.deepEqual(w.jobs(), ['p1_t002-1.zip'], 'the stopped one is not unpacked later');
    w.pid = 0;
    assert.equal((await w.end(ids[1])).state, 'done');
    assert.equal(w.studio.siteOf('p1_t002-1').taskId, 't2');
    assert.equal(w.list.running(), 0);
});

test('two different ZIPs of one name both stay; the same one again is there already; "(1)" of a browser goes', async (t) => {
    const w = world(t);
    const stick = path.join(w.root, 'stick');
    const zip = (dir, name, pkg) => { const p = path.join(stick, dir, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify({ pkg })); return p; };
    const a = zip('a', 'batch.zip', 'p1_t011-1');
    const b = zip('b', 'batch.zip', 'p1_t012-1');
    w.pid = process.pid; // Studio is open: the first one is still waiting when the second comes
    const second = `batch~${sha(fs.readFileSync(b)).slice(0, 12)}.zip`;
    assert.deepEqual((await w.studio.add([a, b])).added, ['batch.zip', second]);
    assert.deepEqual((await w.studio.add([a, b])).there, ['batch.zip', second]);
    w.pid = 0;
    await w.studio.add([zip('c', `${PKG}-repair (1).zip`, PKG)]);
    assert.deepEqual(w.studio.list().shots.map((x) => [x.package, x.fix]), [[PKG, true], ['p1_t011-1', false], ['p1_t012-1', false]]);
});

test('another ZIP named as its shot keeps the exact name Studio reads it by; the one before is unpacked first and kept', async (t) => {
    const w = world(t);
    const stick = path.join(w.root, 'stick');
    fs.mkdirSync(stick);
    const zip = path.join(stick, `${PKG}-repair.zip`);
    fs.writeFileSync(zip, JSON.stringify({ pkg: PKG }));
    w.pid = process.pid;
    await w.studio.add([zip]);
    fs.writeFileSync(zip, JSON.stringify({ pkg: PKG, second: true }));
    const out = await w.studio.add([zip]);
    assert.deepEqual(out.added, []);
    assert.match(out.errors[0].en, /still waits for Studio/);
    assert.ok(out.errors[0].zh);
    w.pid = 0;
    assert.deepEqual((await w.studio.add([zip])).added, [`${PKG}-repair.zip`]);
    assert.deepEqual(w.jobs(), [PKG, `${PKG}-repair.zip`]);
    assert.equal(w.shot().fix, true);
    assert.match(fs.readFileSync(path.join(w.root, 'jobs', `${PKG}-repair.zip`), 'utf8'), /second/);
    assert.equal(fs.readdirSync(path.join(w.root, 'previous-shots')).length, 1);
});

test('a returned folder that differs from the shot here waits beside it as a version, and is told; the work here stays', async (t) => {
    const w = world(t);
    const f = shot(w.root, PKG, { work: 'MINE' });
    const back = path.join(w.root, 'stick', PKG);
    fs.cpSync(f, back, { recursive: true });
    assert.deepEqual((await w.studio.add([back])).there, [PKG], 'the same shot');
    fs.mkdirSync(path.join(back, 'review'));
    fs.writeFileSync(path.join(back, 'review', 'notes.txt'), 'fix the foot');
    for (let i = 0; i < 2; i++) {
        const out = await w.studio.add([back]);
        assert.deepEqual([out.added, out.there], [[], []]);
        assert.match(out.errors[0].en, /Another version of p1_t001-1/);
        assert.ok(out.errors[0].zh);
    }
    const [key, ...more] = fs.readdirSync(path.join(w.root, 'jobs', '.incoming'));
    assert.match(key, /^[0-9a-f]{16}$/);
    assert.equal(more.length, 0);
    const aside = path.join(w.root, 'jobs', '.incoming', key, PKG);
    assert.equal(fs.readFileSync(path.join(aside, 'review', 'notes.txt'), 'utf8'), 'fix the foot');
    assert.ok(!fs.existsSync(path.join(aside, 'work')), 'local state never comes from a stick');
    assert.equal(fs.readFileSync(path.join(f, 'work', `${PKG}.blend`), 'utf8'), 'MINE');
    assert.ok(!fs.existsSync(path.join(f, 'review')));
});

test('"download all" goes on past a refused task and says which; signing out stops it', async (t) => {
    const w = world(t, { row: { state: 'todo' }, max: 4 });
    w.rowOf = (id) => ({ pkg: `p1_t00${id[1]}-1`, zip: `p1_t00${id[1]}-1.zip` });
    w.zipOf = (p) => `p1_t00${/\/tasks\/t(\d)/.exec(p)[1]}-1`;
    w.refuse = (id) => id === 't2';
    const all = ['t1', 't2', 't3'].map((taskId) => ({ taskId, name: 'x.zip', code: taskId.toUpperCase() }));
    const h = handlers('../backend/handlers/work.js', w.ctx);
    const out = await h['work.toStudioAll'](all);
    assert.equal(out.ids.length, 2);
    assert.equal(out.failed.length, 1);
    const { taskId, name, code, zh, en, status } = out.failed[0];
    assert.deepEqual({ taskId, name, code, zh, en }, { taskId: 't2', name: 'T2', code: 'not-allowed', zh: '不可以', en: 'You may not' });
    assert.ok(status >= 400, 'as a refused call says it: the window words it like any other');
    for (const id of out.ids) assert.equal((await w.end(id)).state, 'done');
    w.refuse = (id) => { if (id === 't4') w.session.abort(); return true; };
    await assert.rejects(h['work.toStudioAll']([{ taskId: 't4' }, { taskId: 't5' }]), { name: 'AbortError' });
});

/** A shot of task t1 whose check passed, with its ZIP in finished/ */
function passed(w) {
    const f = shot(w.root, PKG, { work: 'done', site: SITE });
    const zip = path.join(w.root, 'finished', `${PKG}.zip`);
    fs.writeFileSync(zip, 'the zip');
    const stamp = (p) => { const s = fs.statSync(p, { bigint: true }); return [path.basename(p), Number(s.size), `@@${s.mtimeNs}@@`]; };
    const last = {
        check: '1', outcome: 'passed', zip: `${PKG}.zip`, zip_sha256: sha('the zip'), zip_bytes: 7,
        stamp: { scene: stamp(path.join(f, 'work', `${PKG}.blend`)), video: stamp(path.join(f, 'target', 'original.mp4')), links: {}, qc: '0.9.7', repair: false, installation: null }
    };
    const write = (uploaded) => fs.writeFileSync(path.join(f, 'work', 'state.json'), JSON.stringify({ links: {}, last, uploaded }).replace(/"@@(\d+)@@"/g, '$1'));
    write(null);
    const at = new Date(Date.now() - new Date().getTimezoneOffset() * 60e3).toISOString().slice(0, 16).replace('T', ' ');
    return { mark: () => write({ zip: `${PKG}.zip`, stamp: stamp(zip).slice(1), at, to: 'website', sha256: sha('the zip') }) };
}

test('a refusal while the app was closed takes the mark off at the next sign-in; an older one does not', async (t) => {
    const w = world(t);
    const { mark } = passed(w);
    mark();
    await w.studio.listVerified();
    const h = handlers('../backend/handlers/studio.js', { ...w.ctx, settings: { get: (_k, d) => d } }, { dialog: {}, shell: {} });
    w.rows = [{ id: 't1', pkg: PKG, state: 'todo', refused: { at: new Date(Date.now() - 86400e3).toISOString(), text: '' } }];
    await h['studio.matchTasks']();
    assert.ok(w.shot().handedIn);
    w.rows[0].refused.at = new Date(Date.now() + 60e3).toISOString();
    assert.deepEqual((await h['studio.matchTasks']()).ask, [], 'the refused ZIP is not offered again');
    assert.equal(w.shot().handedIn, null);
    assert.ok(w.helped.some((c) => c[0] === 'unmark' && c[1] === PKG && c[2] === sha('the zip')), 'Studio\'s own mark too');
    w.row = { ...w.row, state: 'todo' };
    await w.ctx.uploadFromStudio('g', 't1', PKG); // sent again: it counts once the site has it
    assert.equal(w.shot().handedIn, null);
    await w.upload[3]();
    assert.ok(w.shot().handedIn);
    assert.ok(!w.shot().refused);
});

test('a refusal while the app is running takes the mark off at once; a pass leaves it', async (t) => {
    const w = world(t, { row: { state: 'todo' } });
    const { mark } = passed(w);
    await w.studio.listVerified();
    await w.ctx.uploadFromStudio('g', 't1', PKG);
    const checked = await w.upload[3]();
    mark(); // (the helper is a stub here: what it would have written)
    await checked({ state: 'done', ok: true, text: '' });
    assert.ok(w.shot().handedIn);
    await checked({ state: 'done', ok: false, text: 'refused' });
    assert.equal(w.shot().handedIn, null);
    assert.equal(w.shot().refused, true);
    assert.ok(w.helped.some((c) => c[0] === 'unmark' && c[2] === sha('the zip')));
});

test('a ZIP of another shot than the task\'s is refused before it is sent', async (t) => {
    const w = world(t, { row: { state: 'todo', pkg: 'p1_t002-1' } });
    const file = path.join(w.root, `${PKG}.zip`);
    fs.writeFileSync(file, 'z');
    await assert.rejects(w.ctx.uploadPicked('g', 't2', file, { unchecked: true }), (e) => e.code === 'other-shot' && Boolean(e.zh));
    assert.equal(w.upload, undefined);
    w.row.pkg = PKG;
    await w.ctx.uploadPicked('g', 't2', file, { unchecked: true });
    assert.ok(w.upload);
});
