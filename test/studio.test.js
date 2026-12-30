'use strict';

// Studio inside the app (backend/studio/studio.js) on a temporary folder of fake shots: the list reads Studio's own files the way
// Studio does (jobs.py, upload.py), shots are added from folders and ZIPs, the app folder is set up from the installer's copy
// (settings kept, the old version to app/previous), and "Open in Studio" starts Blender with the shot asked for.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { createStudio, cleanNow, parseJson, same } = require('../backend/studio/studio');
const studioRepo = require('../scripts/studio-dir');
const { findBlender } = require('../backend/studio/blender');
/** These compare the app with Studio's own files, so they need Studio's repository next to this one */
const noStudio = !studioRepo.present && 'Studio\'s repository (Da-ybstudio) is not here';

const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'm3d studio '));
/** JSON the way Python writes it: BigInt file times as plain numbers */
const pyJson = (v) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? `@@${x}@@` : x)).replace(/"@@(\d+)@@"/g, '$1');
const stampOf = (p) => { const s = fs.statSync(p, { bigint: true }); return [path.basename(p), Number(s.size), s.mtimeNs]; };

function fakeRoot() {
    const root = tmp();
    const app = path.join(root, 'app');
    fs.mkdirSync(path.join(app, 'settings'), { recursive: true });
    fs.mkdirSync(path.join(app, 'blender'), { recursive: true });
    fs.writeFileSync(path.join(app, 'blender', 'blender.exe'), 'exe');
    fs.writeFileSync(path.join(app, 'version.json'), JSON.stringify({ tool: '0.7.0', qc: '0.9.7', blender: '5.3.0', ffmpeg: '8.1.2' }));
    fs.writeFileSync(path.join(app, 'settings', 'installation'), 'abc123');
    for (const d of ['jobs', 'finished']) fs.mkdirSync(path.join(root, d));
    return root;
}

function shot(root, pkg, { blend = true, facts, video = true } = {}) {
    const f = path.join(root, 'jobs', pkg);
    fs.mkdirSync(path.join(f, 'target'), { recursive: true });
    if (video) fs.writeFileSync(path.join(f, 'target', 'original.mp4'), 'video');
    fs.writeFileSync(path.join(f, 'start.blend'), 'start');
    if (facts) fs.writeFileSync(path.join(f, 'job.json'), JSON.stringify(facts));
    if (blend) {
        fs.mkdirSync(path.join(f, 'work'), { recursive: true });
        fs.writeFileSync(path.join(f, 'work', `${pkg}.blend`), 'work');
    }
    return f;
}

/** A shot whose last check passed for the work as it is, with its ZIP in finished/ (checks.py and storage.publish) */
function passed(root, pkg, { outcome = 'passed', zipText = 'zip', links = {} } = {}) {
    const f = shot(root, pkg);
    const zip = path.join(root, 'finished', `${pkg}.zip`);
    fs.writeFileSync(zip, zipText);
    const stamp = { scene: stampOf(path.join(f, 'work', `${pkg}.blend`)), video: stampOf(path.join(f, 'target', 'original.mp4')), links, qc: '0.9.7', repair: false, installation: 'abc123' };
    const state = { links, last: { check: '1', outcome, score: 4.5, stamp, zip: `${pkg}.zip`, zip_sha256: sha(zip), zip_bytes: fs.statSync(zip).size } };
    fs.writeFileSync(path.join(f, 'work', 'state.json'), pyJson(state));
    return { f, zip, state };
}

test('big whole numbers in Python JSON stay exact', () => {
    const v = parseJson('{"t": 1734400000123456789, "s": 5, "x": [1.5]}');
    assert.equal(v.t, 1734400000123456789n);
    assert.equal(v.s, 5);
    assert.ok(same({ a: [1, 2n], b: { c: 'x' } }, { b: { c: 'x' }, a: [1, 2] }));
    assert.ok(!same({ a: 1 }, { a: 1, b: 2 }));
});

test('the shot list reads Studio\'s status the way Studio does', async () => {
    const root = fakeRoot();
    shot(root, 'p1_t001-1', { blend: false });
    shot(root, 'p1_t002-1');
    passed(root, 'p1_t003-1');
    passed(root, 'p1_t004-1', { outcome: 'problems' });
    const gone = passed(root, 'p1_t005-1');
    fs.rmSync(gone.zip);
    const changed = passed(root, 'p1_t006-1');
    fs.writeFileSync(path.join(changed.f, 'work', 'p1_t006-1.blend'), 'edited since the check');
    shot(root, 'p1_t007-1', { video: false });
    shot(root, 'p1_t008-1', { facts: { schema: 1, package: 'p1_t008-1', qc_version: '0.8.0' } });
    shot(root, 'p1_t009-1', { facts: { schema: 2, package: 'p1_t009-1' } });
    fs.mkdirSync(path.join(root, 'jobs', 'Not A Shot'));
    fs.writeFileSync(path.join(root, 'jobs', 'batch-1.zip'), 'zip');
    const studio = createStudio({ root });
    // a finished ZIP is read beside the app: first shown as being verified, then as it is
    assert.deepEqual(studio.list().shots.find((s) => s.package === 'p1_t003-1').zip, { name: 'p1_t003-1.zip', size: 3, verifying: true });
    const { shots, zips } = await studio.listVerified();
    const by = Object.fromEntries(shots.map((s) => [s.package, s]));
    assert.deepEqual(Object.keys(by), ['p1_t001-1', 'p1_t002-1', 'p1_t003-1', 'p1_t004-1', 'p1_t005-1', 'p1_t006-1', 'p1_t007-1', 'p1_t008-1', 'p1_t009-1']);
    assert.equal(by['p1_t001-1'].status, 'new');
    assert.equal(by['p1_t002-1'].status, 'working');
    assert.equal(by['p1_t003-1'].status, 'ready');
    assert.match(by['p1_t003-1'].zip.sha256, /^[a-f0-9]{64}$/);
    assert.equal(by['p1_t003-1'].zip.name, 'p1_t003-1.zip');
    assert.equal(by['p1_t003-1'].zip.size, 3);
    assert.deepEqual(by['p1_t003-1'].check, { outcome: 'passed', score: 4.5 });
    assert.equal(by['p1_t004-1'].status, 'problems');
    assert.equal(by['p1_t005-1'].status, 'working', 'a passed shot whose ZIP is gone is still in work');
    assert.equal(by['p1_t006-1'].status, 'working', 'the work changed since the check');
    assert.equal(by['p1_t007-1'].status, 'broken');
    assert.match(by['p1_t007-1'].problem.en, /video/);
    assert.equal(by['p1_t008-1'].status, 'broken', 'another QC version');
    assert.equal(by['p1_t009-1'].status, 'broken', 'a job.json of another schema');
    assert.deepEqual(zips, ['batch-1.zip']);
    // a ZIP changed after its check (same size, other bytes) is not the passed one
    const z = path.join(root, 'finished', 'p1_t003-1.zip');
    fs.writeFileSync(z, 'zap');
    assert.equal((await createStudio({ root }).listVerified()).shots.find((s) => s.package === 'p1_t003-1').status, 'working');
});

test('handed in: only for the same ZIP; site.json maps a shot to its task', async () => {
    const root = fakeRoot();
    const { f, zip, state } = passed(root, 'p1_t001-1');
    const s = fs.statSync(zip, { bigint: true });
    fs.writeFileSync(path.join(f, 'work', 'state.json'), pyJson({ ...state, uploaded: { zip: 'p1_t001-1.zip', stamp: [Number(s.size), s.mtimeNs], at: '2026-12-17 10:00', to: 'E:' } }));
    const studio = createStudio({ root });
    assert.deepEqual(studio.list().shots[0].handedIn, { at: '2026-12-17 10:00', to: 'E:' });
    assert.equal(studio.siteOf('p1_t001-1'), null);
    studio.setSite('p1_t001-1', { taskId: 't-1', org: 'g1', code: 'SH010', downloadedAt: '2026-12-17T10:00:00Z' });
    assert.equal(studio.siteOf('p1_t001-1').code, 'SH010');
    assert.equal(studio.list().shots[0].site.taskId, 't-1');
    assert.equal(studio.siteOf('../x'), null);
    assert.throws(() => studio.setSite('p9_t001-1', {}), /not in Studio any more/);
    assert.equal(studio.finishedZip('p1_t001-1', (await studio.listVerified()).shots), zip);
});

test('adding shots: shot folders without their work, folders of shots, ZIPs through Studio\'s unpacking', async () => {
    const root = fakeRoot();
    const stick = tmp();
    const a = path.join(stick, 'p2_t001-1');
    fs.mkdirSync(path.join(a, 'target'), { recursive: true });
    fs.writeFileSync(path.join(a, 'start.blend'), 's');
    fs.writeFileSync(path.join(a, 'target', 'original.mp4'), 'v');
    fs.mkdirSync(path.join(a, 'work'));
    fs.writeFileSync(path.join(a, 'work', 'state.json'), '{"last": {"outcome": "passed"}}');
    const many = path.join(stick, 'Model3D-jobs');
    fs.mkdirSync(path.join(many, 'p2_t002-1'), { recursive: true });
    fs.writeFileSync(path.join(many, 'p2_t002-1', 'start.blend'), 's');
    fs.writeFileSync(path.join(many, 'p2_t003-1.zip'), 'zip');
    const calls = [];
    const run = async (file, args) => { calls.push(args.slice(-2)); return { code: 0, stdout: '{"ok": true, "jobs": [], "errors": []}\n' }; };
    // Studio's Python is found in app/blender/<version>/python/bin
    fs.mkdirSync(path.join(root, 'app', 'blender', '5.3', 'python', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(root, 'app', 'blender', '5.3', 'python', 'bin', 'python.exe'), '');
    const studio = createStudio({ root, run });
    const out = await studio.add([a, many, path.join(stick, 'nothing.txt')]);
    assert.deepEqual(out.added.sort(), ['p2_t001-1', 'p2_t002-1', 'p2_t003-1.zip']);
    assert.deepEqual(out.skipped, ['nothing.txt']);
    assert.ok(fs.existsSync(path.join(root, 'jobs', 'p2_t001-1', 'start.blend')));
    assert.ok(!fs.existsSync(path.join(root, 'jobs', 'p2_t001-1', 'work')), 'local state never comes from a stick');
    assert.ok(fs.existsSync(path.join(root, 'jobs', 'p2_t003-1.zip')));
    assert.deepEqual(calls, [[root, 'unpack']]);
    const again = await studio.add([a]);
    assert.deepEqual(again.there, ['p2_t001-1']);
});

test('a ZIP never just waits: the list unpacks it, and one Studio cannot use shows why until a new copy comes', async () => {
    const root = fakeRoot();
    fs.mkdirSync(path.join(root, 'jobs'), { recursive: true });
    fs.writeFileSync(path.join(root, 'jobs', 'T006_p2_t006-1.zip'), 'zip');
    fs.mkdirSync(path.join(root, 'app', 'blender', '5.3', 'python', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(root, 'app', 'blender', '5.3', 'python', 'bin', 'python.exe'), '');
    let calls = 0;
    const run = async () => {
        calls += 1;
        return { code: 0, stdout: '{"ok": true, "jobs": [], "errors": [{"zip": "T006_p2_t006-1.zip", "ok": false, "zh": "没有镜头文件夹。", "en": "holds no shot folders."}]}\n' };
    };
    const studio = createStudio({ root, run });
    const first = await studio.listFresh();
    assert.equal(calls, 1);
    assert.deepEqual(first.zipErrors, { 'T006_p2_t006-1.zip': { zh: '没有镜头文件夹。', en: 'holds no shot folders.' } });
    await studio.listFresh();
    assert.equal(calls, 1, 'the same failed ZIP is not unpacked again on every refresh');
    fs.writeFileSync(path.join(root, 'jobs', 'T006_p2_t006-1.zip'), 'a new copy');
    await studio.listFresh();
    assert.equal(calls, 2, 'a new copy is tried again');
});

test('setting up: app/ from the installer when its version differs, settings kept, the old version to app/previous', async () => {
    const root = tmp();
    const source = path.join(tmp(), 'app');
    const make = (dir, v) => {
        for (const d of ['addon/model3d_studio', 'blender/5.3/python/bin', 'ffmpeg', 'skills', 'scripts', 'guide', 'sample', 'settings']) fs.mkdirSync(path.join(dir, d), { recursive: true });
        fs.writeFileSync(path.join(dir, 'addon', 'model3d_studio', 'flow.py'), `# ${v}`);
        fs.writeFileSync(path.join(dir, 'blender', 'blender.exe'), 'exe');
        fs.writeFileSync(path.join(dir, 'studio.py'), `# ${v}`);
        fs.writeFileSync(path.join(dir, 'recover.py'), '#');
        fs.writeFileSync(path.join(dir, 'settings', 'studio.json'), '{"from": "the build"}');
        fs.writeFileSync(path.join(dir, 'version.json'), JSON.stringify({ tool: v, blender: '5.3.0', ffmpeg: '8.1.2' }));
    };
    make(source, '0.7.0');
    let studio = createStudio({ root, source });
    assert.equal(studio.state().installed, false);
    assert.deepEqual(await studio.setup(), { changed: true, from: '', to: '0.7.0' });
    for (const d of ['jobs', 'finished', 'tmp', 'help', 'models']) assert.ok(fs.existsSync(path.join(root, d)), d);
    assert.equal(studio.state().installed, true);
    assert.ok(!fs.existsSync(path.join(root, 'app', 'settings', 'studio.json')), 'the build\'s own settings are not shipped');
    fs.writeFileSync(path.join(root, 'app', 'settings', 'installation'), 'mine');
    assert.deepEqual(await studio.setup(), { changed: false });
    // a new version in the installer
    make(source, '0.8.0');
    studio = createStudio({ root, source });
    const r = await studio.setup();
    assert.deepEqual(r, { changed: true, from: '0.7.0', to: '0.8.0' });
    assert.equal(fs.readFileSync(path.join(root, 'app', 'studio.py'), 'utf8'), '# 0.8.0');
    assert.equal(fs.readFileSync(path.join(root, 'app', 'previous', 'studio.py'), 'utf8'), '# 0.7.0');
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'app', 'previous', 'version.json'))).tool, '0.7.0');
    assert.equal(fs.readFileSync(path.join(root, 'app', 'settings', 'installation'), 'utf8'), 'mine');
    for (const n of ['.update-new', '.update-old', '.update-spare', '.update-journal']) assert.ok(!fs.existsSync(path.join(root, 'app', n)), n);
    assert.equal(studio.state().version, '0.8.0');

    make(source, '0.8.4');
    await studio.setup();
    const work = path.join(shot(root, 'p1_t001-1'), 'work', 'p1_t001-1.blend');
    const version = path.join(source, 'version.json');
    fs.writeFileSync(version, JSON.stringify({ ...JSON.parse(fs.readFileSync(version, 'utf8')), bundleRevision: 2 }));
    fs.writeFileSync(path.join(source, 'studio.py'), '# refreshed');
    assert.deepEqual(await studio.setup(), { changed: true, from: '0.8.4', to: '0.8.4' });
    assert.equal(fs.readFileSync(path.join(root, 'app', 'studio.py'), 'utf8'), '# refreshed');
    assert.equal(fs.readFileSync(path.join(root, 'app', 'previous', 'studio.py'), 'utf8'), '# 0.8.4');
    assert.equal(fs.readFileSync(work, 'utf8'), 'work');
    assert.equal(fs.readFileSync(path.join(root, 'app', 'settings', 'installation'), 'utf8'), 'mine');
    assert.deepEqual(await studio.setup(), { changed: false });
});

test('Open in Studio: Blender with the add-on and the shot asked for; open.json when it runs already', async () => {
    const root = fakeRoot();
    shot(root, 'p1_t001-1');
    const started = [];
    const kept = {};
    const spawn = (file, args, o) => {
        const c = new EventEmitter();
        c.pid = 4242;
        c.exitCode = null;
        c.killed = false;
        c.unref = () => {};
        started.push({ file, args, env: o.env, cwd: o.cwd, detached: o.detached });
        c.end = (code) => { c.exitCode = code; c.emit('exit', code); };
        started.at(-1).child = c;
        return c;
    };
    const exits = [];
    let lang = 'en';
    const studio = createStudio({ root, spawn, lang: () => lang, onExit: (x) => exits.push(x), keep: { get: (k, d) => kept[k] ?? d, set: (k, v) => { kept[k] = v; } } });
    assert.deepEqual(await studio.open('p1_t001-1'), { started: true, pid: 4242 });
    assert.equal(started.length, 1);
    assert.equal(started[0].file, path.join(root, 'app', 'blender', 'blender.exe'));
    assert.deepEqual(started[0].args, ['--app-template', 'Model3D', '--offline-mode', '--disable-autoexec', '--window-maximized']);
    assert.equal(started[0].env.BLENDER_SYSTEM_SCRIPTS, path.join(root, 'app', 'scripts'));
    assert.equal(started[0].env.TEMP, path.join(root, 'tmp'));
    assert.equal(started[0].env.MODEL3D_APP_LANG, 'en', "Studio speaks the app's language");
    assert.equal(started[0].detached, true, 'it stays open when the app ends');
    assert.ok(!Object.keys(started[0].env).some((k) => /^ELECTRON_/.test(k)));
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'app', 'settings', 'open.json'))).package, 'p1_t001-1');
    assert.equal(kept.studioPid, 4242);
    assert.equal(studio.running(), true);
    assert.deepEqual(await studio.open('p1_t001-1'), { started: false });
    assert.equal(started.length, 1, 'one Studio');
    started[0].child.end(0);
    assert.equal(studio.running(), false);
    assert.equal(kept.studioPid, 0);
    assert.deepEqual(exits, [{ code: 0 }]);
    lang = 'zh';
    await studio.open('p1_t001-1');
    assert.equal(started[1].env.MODEL3D_APP_LANG, 'zh', 'as it is when Studio is opened');
    started[1].child.end(0);
    await assert.rejects(studio.open('../evil'), /not in Studio any more/);
});

test('Blender stays open when the app ends, whatever ended it, and the next start finds it and hears that it closed', { skip: process.platform !== 'win32' && 'Windows' }, async (t) => {
    const { spawn } = require('child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d-stays-'));
    // a harmless program under Blender's name, so tasklist takes it for Blender
    const exe = path.join(dir, 'blender.exe');
    fs.copyFileSync(process.execPath, exe);
    const pids = [];
    const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (_) { return false; } };
    const until = async (ready, what) => {
        for (const end = Date.now() + 60_000; !ready() && Date.now() < end;) await new Promise((r) => setTimeout(r, 50));
        assert.ok(ready(), what);
    };
    t.after(async () => {
        for (const pid of pids) if (alive(pid)) process.kill(pid);
        await until(() => pids.every((pid) => !alive(pid)), 'the stand-ins ended');
        // (Windows holds a program's file a moment longer than the program runs, and Node's rmSync does not wait between its tries)
        await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    });
    // the app: opens Studio as launch.js does, says its number, then ends or waits to be ended
    const app = `
        const { spawn } = require('child_process');
        const [launch, root, exe, how] = process.argv.slice(1);
        const { createLauncher } = require(launch);
        createLauncher({ root, installing: () => null, installed: () => true, blender: () => exe, python: () => '', pyEnv: () => ({}), run: null, problemOf: () => null,
            spawn: (file, args, o) => spawn(file, ['-e', 'setTimeout(() => {}, 300000)'], o), keep: {}, window: {}, closed() {}, onChange() {}, onExit() {} })
            .open().then(({ pid }) => { process.stdout.write(pid + '\\n', () => { if (how === 'quits') process.exit(0); }); if (how !== 'quits') setInterval(() => {}, 1000); });`;
    for (const how of ['quits', 'is ended']) {
        const root = path.join(dir, how);
        const a = spawn(process.execPath, ['-e', app, require.resolve('../backend/studio/launch'), root, exe, how], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
        const ended = new Promise((r) => { a.once('exit', r); });
        const pid = Number(await new Promise((r) => { a.stdout.once('data', (d) => r(String(d))); }));
        assert.ok(pid > 0);
        pids.push(pid);
        if (how !== 'quits') a.kill();
        await ended;
        await new Promise((r) => setTimeout(r, 500));
        assert.ok(alive(pid), `the app ${how}: Blender is still open`);

        // the next start of the app
        const { createBlenderCheck } = require('../backend/studio/blendercheck');
        const { createLauncher } = require('../backend/studio/launch');
        const kept = { studioPid: pid };
        let closed = 0;
        const next = createLauncher({
            root, installing: () => null, installed: () => true, blender: () => exe, python: () => '', pyEnv: () => ({}), run: null, problemOf: () => null,
            spawn: () => { throw new Error('a second Blender'); }, window: {}, closed: () => { closed += 1; }, onChange() {}, onExit() {},
            keep: { get: (k) => kept[k], set: (k, v) => { kept[k] = v; }, isBlender: createBlenderCheck(() => {}) }
        });
        assert.equal(next.pid(), pid);
        await until(() => !next.unsure(), 'Windows says that it is Blender');
        assert.deepEqual([next.running(), await next.open('practice')], [true, { started: false }], 'the open Blender is asked, no second one starts');
        assert.equal(closed, 0);
        if (how === 'quits') process.kill(pid); else assert.equal(await next.forceClose(), true);
        await until(() => !alive(pid) && !next.running(), 'closed');
        assert.equal(kept.studioPid, 0);
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(closed, 1, 'what waits for Studio to close is done, once');
    }
});

/** The add-on's own cards.json in the fake Studio folder, and a check of a shot with these findings */
function withCards(root) {
    const dir = path.join(root, 'app', 'addon', 'model3d_studio');
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(path.join(studioRepo.dir, 'addon', 'model3d_studio', 'cards.json'), path.join(dir, 'cards.json'));
}
function checked(f, findings, check = '1') {
    fs.mkdirSync(path.join(f, 'work', 'checks', check), { recursive: true });
    fs.writeFileSync(path.join(f, 'work', 'checks', check, 'result.json'), JSON.stringify({ outcome: 'problems', score: 3, findings }));
}

test('the top problem of the last check: the problem to start with, in the card\'s own words', { skip: noStudio }, () => {
    const root = fakeRoot();
    withCards(root);
    // failures before warnings; then the section (fix, look, other) and the order of the groups; notes are no problems
    const a = passed(root, 'p1_t001-1', { outcome: 'problems' });
    checked(a.f, [
        { id: 'effective_width_uncertain', level: 'warn', msg: 'video' },
        { id: 'alignment_unverified', level: 'warn', msg: 'eyes' },
        { id: 'contact', level: 'warn', msg: 'you' },
        { id: 'shot_cut', level: 'fail', msg: 'video fail' },
        { id: 'scene_missing', level: 'fail', msg: 'tool fail' },
        { id: 'something_new', level: 'info', msg: 'a note' }
    ]);
    const b = passed(root, 'p1_t002-1', { outcome: 'problems' });
    checked(b.f, [{ id: 'foot_slide', level: 'warn', msg: 'x' }, { id: 'brand_new_finding', level: 'warn', msg: 'y' }]);
    passed(root, 'p1_t003-1', { outcome: 'problems' }); // no result.json at all
    const d = passed(root, 'p1_t004-1', { outcome: 'problems' }); // a check name that tries to leave the folder
    fs.writeFileSync(path.join(d.f, 'work', 'state.json'), pyJson({ last: { ...d.state.last, check: '../../x' } }));
    const g = passed(root, 'p1_t007-1', { outcome: 'problems' });
    checked(g.f, [{ id: 'scene_missing', level: 'warn', msg: 'tool' }, { id: 'alignment_unverified', level: 'warn', msg: 'eyes' }, { id: 'effective_width_uncertain', level: 'warn', msg: 'video' }]);
    const e = passed(root, 'p1_t005-1', { outcome: 'passed' });
    checked(e.f, [{ id: 'contact', level: 'warn', msg: 'a warning of a passed shot' }]);
    const f = passed(root, 'p1_t006-1', { outcome: 'problems' });
    checked(f.f, [{ id: 'info_only', level: 'info', msg: 'a note' }]);
    const by = Object.fromEntries(createStudio({ root }).list().shots.map((x) => [x.package, x]));
    const title = JSON.parse(fs.readFileSync(path.join(root, 'app', 'addon', 'model3d_studio', 'cards.json'), 'utf8')).cards.scene_missing.title;
    assert.deepEqual(by['p1_t001-1'].top, { id: 'scene_missing', level: 'fail', title: { zh: title[0], en: title[1] }, count: 5 });
    assert.equal(by['p1_t002-1'].top.id, 'foot_slide', 'a known card before one the tool does not know');
    assert.equal(by['p1_t002-1'].top.title.en, 'A foot slides on the floor');
    assert.equal(by['p1_t002-1'].top.count, 2);
    assert.equal(createStudio({ root }).list().shots.find((x) => x.package === 'p1_t002-1').top.id, 'foot_slide');
    assert.equal(by['p1_t007-1'].top.id, 'alignment_unverified', 'a warning to look at before one from the tool');
    assert.equal(by['p1_t003-1'].top, null, 'no result.json');
    assert.equal(by['p1_t004-1'].top, null, 'no way out of the shot folder');
    assert.equal(by['p1_t005-1'].top, null, 'only a shot with problems has one');
    assert.equal(by['p1_t006-1'].top, null, 'notes are not problems');
    // an unknown finding takes the fallback card's words, as Studio does
    checked(b.f, [{ id: 'brand_new_finding', level: 'warn', msg: 'y' }]);
    const other = createStudio({ root }).list().shots.find((x) => x.package === 'p1_t002-1').top;
    assert.equal(other.id, 'brand_new_finding');
    assert.equal(other.title.en, 'Another problem');
    // without cards.json the problem is still known, only its title is not
    fs.rmSync(path.join(root, 'app', 'addon'), { recursive: true });
    const bare = createStudio({ root }).list().shots.find((x) => x.package === 'p1_t002-1').top;
    assert.equal(bare.id, 'brand_new_finding');
    assert.equal(bare.title, null);
});

test('Open at the problem: open.json gets the problem to stand on, only in the shapes Studio takes', { skip: noStudio }, async () => {
    const root = fakeRoot();
    withCards(root);
    const a = passed(root, 'p1_t001-1', { outcome: 'problems' });
    checked(a.f, [{ id: 'contact', level: 'fail', msg: 'x' }, { id: 'foot_slide', level: 'warn', msg: 'y' }]);
    shot(root, 'p1_t002-1');
    const spawn = () => { const c = new EventEmitter(); c.pid = 7; c.exitCode = null; c.killed = false; c.unref = () => {}; return c; };
    const studio = createStudio({ root, spawn, keep: { get: () => 0, set: () => {} } });
    const file = path.join(root, 'app', 'settings', 'open.json');
    const asked = () => JSON.parse(fs.readFileSync(file, 'utf8'));
    await studio.open('p1_t001-1', { problem: true });
    assert.deepEqual(Object.keys(asked()).sort(), ['at', 'card', 'package']);
    assert.equal(asked().card, 'contact');
    assert.equal(asked().package, 'p1_t001-1');
    await studio.open('p1_t001-1');
    assert.deepEqual(Object.keys(asked()).sort(), ['at', 'package'], 'a plain open asks for no place');
    await studio.open('p1_t002-1', { problem: true });
    assert.deepEqual(Object.keys(asked()).sort(), ['at', 'package'], 'a shot without a check has no problem to stand on');
    await studio.open('p1_t001-1', { card: 'foot_slide', frame: 137 });
    assert.deepEqual([asked().card, asked().frame], ['foot_slide', 137]);
    await studio.open('p1_t001-1', { card: '../x', frame: -4 });
    assert.deepEqual(Object.keys(asked()).sort(), ['at', 'package']);
    await studio.open('p1_t001-1', { card: 'a b', frame: 1.5 });
    assert.deepEqual(Object.keys(asked()).sort(), ['at', 'package']);
    await studio.open('practice', { problem: true });
    assert.deepEqual(Object.keys(asked()).sort(), ['at', 'package'], 'never for the practice shot');
});

test('the shot list follows Studio: when its process ends, and when now.json shows another shot, a finished check or the tasker leaving', async (t) => {
    const root = fakeRoot();
    shot(root, 'p1_t001-1');
    const changes = [];
    const kept = {};
    let child;
    const spawn = () => { child = new EventEmitter(); child.pid = 4243; child.exitCode = null; child.killed = false; child.unref = () => {}; return child; };
    const studio = createStudio({ root, spawn, onChange: (k) => changes.push(k), keep: { get: (k, d) => kept[k] ?? d, set: (k, v) => { kept[k] = v; } } });
    await studio.open('p1_t001-1');
    child.exitCode = 0;
    child.emit('exit', 0);
    assert.deepEqual(changes, ['shots'], 'Studio closed: the list is read again at once');
    // a Studio the app did not start (Start Model3D.bat): only now.json tells
    changes.length = 0;
    const seen = [];
    const now = (o) => fs.writeFileSync(path.join(root, 'app', 'settings', 'now.json'), JSON.stringify({ package: 'p1_t001-1', step: 'work', checking: false, check: null, active: true, at: 'a', ...o }));
    t.after(() => studio.stopWatching());
    const until = async (ready) => {
        const deadline = Date.now() + 8000;
        while (!ready() && Date.now() < deadline) await new Promise(r => setTimeout(r, 50));
        assert.ok(ready(), 'Studio watcher did not report the expected change');
    };
    studio.watch((n) => seen.push(n));
    await until(() => seen.length > 0);
    assert.deepEqual(changes, [], 'the first look is no change');
    now({});
    await until(() => changes.length >= 1);
    assert.deepEqual(changes, ['shots'], 'Studio started on a shot');
    now({ at: 'b' });
    await until(() => seen.length >= 3);
    await new Promise(r => setTimeout(r, 600));
    assert.deepEqual(changes, ['shots'], 'the heartbeat only changes the time');
    now({ checking: true });
    await until(() => changes.length >= 2);
    now({ checking: false, check: { outcome: 'problems', score: 3, parts: { fail: 1, warn: 0 }, at: 'c' } });
    await until(() => changes.length >= 3);
    assert.equal(changes.length, 3, 'a check began and ended');
    now({ active: false, check: { outcome: 'problems', score: 3, parts: { fail: 1, warn: 0 }, at: 'c' }, at: 'd' });
    await until(() => changes.length >= 4);
    studio.stopWatching();
    assert.equal(changes.length, 4, 'the tasker left');
    assert.ok(seen.length >= 5);
});

test('now.json: only the agreed keys and shapes; watched for changes', async () => {
    assert.deepEqual(cleanNow({ package: 'p1_t001-1', step: 'work', checking: true, check: { outcome: 'passed', score: 4.5, parts: { fail: 0, warn: 2 }, at: 'x', extra: 1 }, active: true, at: 'now', path: 'C:\\secret' }),
        { package: 'p1_t001-1', step: 'work', checking: true, check: { outcome: 'passed', score: 4.5, parts: { fail: 0, warn: 2 }, at: 'x' }, active: true, at: 'now' });
    assert.deepEqual(cleanNow({ package: '../x', step: 'hack' }), { package: null, step: 'choose', checking: false, check: null, active: false, at: '' });
    const root = fakeRoot();
    const studio = createStudio({ root });
    const seen = [];
    studio.watch((n) => seen.push(n));
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual(seen, [null]);
    fs.writeFileSync(path.join(root, 'app', 'settings', 'now.json'), JSON.stringify({ package: 'p1_t001-1', step: 'prepare', checking: false, check: null, active: true, at: 'a' }));
    for (let i = 0; i < 40 && seen.length < 2; i++) await new Promise((r) => setTimeout(r, 100));
    studio.stopWatching();
    assert.equal(seen.length, 2);
    assert.equal(seen[1].step, 'prepare');
});

const { installPlan, updateNames, swapParts, UPDATE_NAMES } = require('../backend/studio/install');

test('install plan: Studio\'s parts only when the installer\'s are newer; Blender / FFmpeg when their pins differ', () => {
    const v = (tool, o = {}) => ({ tool, blender: '5.3.0', ffmpeg: '8.1.2', ffmpeg_build: 'x', ...o });
    assert.deepEqual(installPlan(null, v('0.7.0')), { parts: true, blender: true, ffmpeg: true }, 'nothing installed');
    assert.equal(installPlan(v('0.7.0'), v('0.7.0')), null, 'the same version');
    const rebuilt = { ...v('0.8.4'), bundleRevision: 2 };
    assert.deepEqual(installPlan(v('0.8.4'), rebuilt), { parts: true, blender: false, ffmpeg: false });
    assert.equal(installPlan(rebuilt, rebuilt), null);
    assert.equal(installPlan(rebuilt, v('0.8.4')), null);
    assert.equal(installPlan(v('0.9.0'), rebuilt), null);
    assert.equal(installPlan({ ...v('0.7.0'), sha256: { a: '1' } }, v('0.7.0')), null, 'only other text in version.json');
    assert.equal(installPlan(v('0.9.0'), v('0.7.0')), null, 'an update Studio installed itself is never taken back');
    assert.deepEqual(installPlan(v('0.7.0'), v('0.7.1')), { parts: true, blender: false, ffmpeg: false });
    assert.deepEqual(installPlan(v('0.7.0'), v('0.7.0', { blender: '5.4.0' })), { parts: false, blender: true, ffmpeg: false });
    assert.deepEqual(installPlan(v('0.9.0'), v('0.7.0', { ffmpeg_build: 'y' })), { parts: false, blender: false, ffmpeg: true });
    // the pins the app last copied count over an installed version.json that does not say
    assert.equal(installPlan(v('0.7.0', { blender: '' }), v('0.7.0'), { blender: '5.3.0', ffmpeg: '8.1.2', ffmpeg_build: 'x' }), null);
    assert.equal(installPlan(v('0.7.0'), null), null);
});

test('the parts an update replaces are read from Studio\'s own recovery.py NAMES', { skip: noStudio }, () => {
    const own = updateNames(studioRepo.dir);
    const text = fs.readFileSync(path.join(studioRepo.dir, 'addon', 'model3d_studio', 'recovery.py'), 'utf8');
    const names = [...(/^NAMES\s*=\s*\(([^)]*)\)/m.exec(text) || [, ''])[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    assert.deepEqual(own, names);
    assert.deepEqual(UPDATE_NAMES, names, 'the list kept for a Studio whose recovery.py cannot be read is the same');
    assert.deepEqual(updateNames(tmp()), UPDATE_NAMES);
});

test('a swap cut off is undone in reverse; its journal stays while a move could not be undone', () => {
    const make = () => {
        const app = path.join(tmp(), 'app');
        fs.mkdirSync(path.join(app, 'addon'), { recursive: true });
        fs.writeFileSync(path.join(app, 'studio.py'), '# old');
        const staging = path.join(app, '.update-new');
        fs.mkdirSync(path.join(staging, 'addon'), { recursive: true });
        fs.writeFileSync(path.join(staging, 'studio.py'), '# new');
        return { app, staging };
    };
    // the new studio.py cannot go in: every move is undone and no journal is left
    let { app, staging } = make();
    const failIn = (from, to) => { if (to === path.join(app, 'studio.py') && from.startsWith(staging)) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); fs.renameSync(from, to); };
    assert.throws(() => swapParts(app, staging, ['addon', 'studio.py'], failIn), (e) => e.undone === true);
    assert.equal(fs.readFileSync(path.join(app, 'studio.py'), 'utf8'), '# old');
    assert.ok(!fs.existsSync(path.join(app, '.update-journal')));
    // ... and one move back fails too: the journal stays for Studio's recover.py
    ({ app, staging } = make());
    let undoing = false;
    const failBoth = (from, to) => {
        if (to === path.join(app, 'studio.py') && from.startsWith(staging)) { undoing = true; throw Object.assign(new Error('busy'), { code: 'EBUSY' }); }
        if (undoing && to === path.join(app, 'addon')) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        fs.renameSync(from, to);
    };
    assert.throws(() => swapParts(app, staging, ['addon', 'studio.py'], failBoth), (e) => e.undone === false);
    const journal = JSON.parse(fs.readFileSync(path.join(app, '.update-journal'), 'utf8'));
    assert.equal(journal.committed, false);
    assert.ok(journal.moves.length >= 2);
});

test('setting up uses Studio\'s own swap (helper swap with the installer\'s add-on) and stops when it refuses', async () => {
    const root = tmp();
    const source = path.join(tmp(), 'app');
    const make = (dir, v) => {
        for (const d of ['addon/model3d_studio', 'blender/5.3/python/bin', 'ffmpeg']) fs.mkdirSync(path.join(dir, d), { recursive: true });
        fs.writeFileSync(path.join(dir, 'blender', 'blender.exe'), 'exe');
        fs.writeFileSync(path.join(dir, 'blender', '5.3', 'python', 'bin', 'python.exe'), '');
        fs.writeFileSync(path.join(dir, 'studio.py'), `# ${v}`);
        fs.writeFileSync(path.join(dir, 'version.json'), JSON.stringify({ tool: v, blender: '5.3.0', ffmpeg: '8.1.2' }));
    };
    make(source, '0.7.0');
    const calls = [];
    let answer = { ok: false, code: 'busy', zh: '忙', en: 'Studio is updating itself.' };
    const run = async (_py, args, o) => { calls.push({ args: args.slice(-3), addon: o.env.MODEL3D_HELPER_ADDON }); return { code: 0, stdout: `${JSON.stringify(answer)}\n` }; };
    await createStudio({ root, source, run }).setup();
    assert.equal(calls.length, 0, 'a first install has nothing to swap');
    make(source, '0.8.0');
    await assert.rejects(createStudio({ root, source, run }).setup(), /updating itself/);
    assert.equal(calls[0].args[1], 'swap');
    assert.equal(calls[0].addon, path.join(source, 'addon'));
    assert.equal(fs.readFileSync(path.join(root, 'app', 'studio.py'), 'utf8'), '# 0.7.0', 'nothing swapped by the app itself');
    // a Studio whose helper has no swap: the app's own copy of it
    answer = { ok: false, code: 'no-swap' };
    assert.deepEqual(await createStudio({ root, source, run }).setup(), { changed: true, from: '0.7.0', to: '0.8.0' });
    assert.equal(fs.readFileSync(path.join(root, 'app', 'studio.py'), 'utf8'), '# 0.8.0');
});

test('while Studio is open the app never unpacks jobs/: added ZIPs wait for Studio', async () => {
    const root = fakeRoot();
    fs.mkdirSync(path.join(root, 'app', 'blender', '5.3', 'python', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(root, 'app', 'blender', '5.3', 'python', 'bin', 'python.exe'), '');
    const stick = tmp();
    fs.writeFileSync(path.join(stick, 'p2_t003-1.zip'), 'zip');
    let calls = 0;
    const run = async () => { calls += 1; return { code: 0, stdout: '{"ok": true, "jobs": [], "errors": []}\n' }; };
    const studio = createStudio({ root, run, keep: { get: () => process.pid, set: () => {}, isBlender: () => true } });
    assert.equal(studio.running(), true);
    const out = await studio.add([path.join(stick, 'p2_t003-1.zip')]);
    assert.deepEqual(out.added, ['p2_t003-1.zip']);
    assert.equal(out.waiting, true);
    assert.equal((await studio.unpackNow()).code, 'studio-open');
    await studio.listFresh();
    assert.equal(calls, 0);
});

test('the pending ZIP list skips unpacked copies and tolerates damaged timestamps', t => {
    const root = fakeRoot();
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const jobs = path.join(root, 'jobs');
    for (const file of ['done.zip', 'b.ZIP', 'a.zip']) fs.writeFileSync(path.join(jobs, file), 'x');
    fs.mkdirSync(path.join(jobs, 'folder.zip'));
    fs.writeFileSync(path.join(jobs, '.unpacked.json'), pyJson({
        'done.zip': stampOf(path.join(jobs, 'done.zip')).slice(1), 'a.zip': [1, 1.25]
    }));
    assert.deepEqual(createStudio({ root }).list().zips, ['a.zip', 'b.ZIP']);
});

test('Blender is installed apart from Studio: found in its usual place or the one chosen, only of the right series; no Studio program, no Studio', () => {
    const root = fakeRoot();
    const app = path.join(root, 'app');
    fs.rmSync(path.join(app, 'blender'), { recursive: true, force: true });
    fs.writeFileSync(path.join(app, 'version.json'), JSON.stringify({ tool: '1.0.0', blender: '5.3.0' }));
    const programs = tmp();
    const env = { ProgramFiles: programs };
    assert.equal(findBlender(app, env), '');
    const exe = path.join(programs, 'Blender Foundation', 'Blender 5.3', 'blender.exe');
    fs.mkdirSync(path.join(path.dirname(exe), '5.3'), { recursive: true });
    fs.writeFileSync(exe, '');
    assert.equal(findBlender(app, env), exe);
    const old = path.join(tmp(), 'blender.exe');
    fs.writeFileSync(old, '');
    fs.mkdirSync(path.join(app, 'settings'), { recursive: true });
    fs.writeFileSync(path.join(app, 'settings', 'blender.txt'), old);
    assert.equal(findBlender(app, env), exe, 'a chosen Blender of another series does not count');
    fs.mkdirSync(path.join(path.dirname(old), '5.3'));
    assert.equal(findBlender(app, env), old);
    assert.equal(createStudio({ root }).state().installed, true);
    assert.equal(createStudio({ root, program: () => false }).state().installed, false, 'Studio was uninstalled');
});
