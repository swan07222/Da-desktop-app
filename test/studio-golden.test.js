'use strict';

// The app's copy of Studio's rules held next to Studio's own Python on the same folders: Job.status and upload.finished_zip
// (jobs.py, upload.py) against backend/studio/shots.js, and studio-helper.py's swap and mark with the real modules. Runs with
// the Python of a built Studio; skipped where Studio's repository (scripts/studio-dir.js) or its build is not there.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { createStudio } = require('../backend/studio/studio');
const studioRepo = require('../scripts/studio-dir');

const ADDON = path.join(studioRepo.dir, 'addon');
const pythonOf = () => {
    const dir = path.join(studioRepo.built(), 'blender');
    try {
        for (const d of fs.readdirSync(dir).sort()) {
            const p = path.join(dir, d, 'python', 'bin', 'python.exe');
            if (/^\d/.test(d) && fs.existsSync(p)) return p;
        }
    } catch (_) { /* none */ }
    return '';
};
const PY = pythonOf();
const skip = !PY && 'no built Studio Python (Da-ybstudio)';

const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const pyJson = (v) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? `@@${x}@@` : x)).replace(/"@@(\d+)@@"/g, '$1');
const stampOf = (p) => { const s = fs.statSync(p, { bigint: true }); return [path.basename(p), Number(s.size), s.mtimeNs]; };

function fakeRoot() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d golden '));
    const app = path.join(root, 'app');
    fs.mkdirSync(path.join(app, 'settings'), { recursive: true });
    fs.mkdirSync(path.join(app, 'blender', '5.3', 'python', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(app, 'blender', 'blender.exe'), 'exe');
    fs.writeFileSync(path.join(app, 'blender', '5.3', 'python', 'bin', 'python.exe'), '');
    fs.writeFileSync(path.join(app, 'version.json'), JSON.stringify({ tool: '0.7.0', qc: '0.9.7', blender: '5.3.0', ffmpeg: '8.1.2' }));
    fs.writeFileSync(path.join(app, 'settings', 'installation'), 'abc123');
    for (const d of ['jobs', 'finished', 'tmp']) fs.mkdirSync(path.join(root, d));
    return root;
}
function shot(root, pkg, { blend = true, facts, video = true } = {}) {
    const f = path.join(root, 'jobs', pkg);
    fs.mkdirSync(path.join(f, 'target'), { recursive: true });
    if (video) fs.writeFileSync(path.join(f, 'target', 'original.mp4'), 'video');
    fs.writeFileSync(path.join(f, 'start.blend'), 'start');
    if (facts) fs.writeFileSync(path.join(f, 'job.json'), JSON.stringify(facts));
    if (blend) { fs.mkdirSync(path.join(f, 'work'), { recursive: true }); fs.writeFileSync(path.join(f, 'work', `${pkg}.blend`), 'work'); }
    return f;
}
function passed(root, pkg, { outcome = 'passed', repair = false } = {}) {
    const f = shot(root, pkg);
    if (repair) fs.mkdirSync(path.join(f, 'review'));
    const name = `${pkg}${repair ? '-repair' : ''}.zip`;
    const zip = path.join(root, 'finished', name);
    fs.writeFileSync(zip, `zip of ${pkg}`);
    const stamp = { scene: stampOf(path.join(f, 'work', `${pkg}.blend`)), video: stampOf(path.join(f, 'target', 'original.mp4')), links: {}, qc: '0.9.7', repair, installation: 'abc123' };
    fs.writeFileSync(path.join(f, 'work', 'state.json'), pyJson({ links: {}, last: { check: '1', outcome, score: 4.5, stamp, zip: name, zip_sha256: sha(zip), zip_bytes: fs.statSync(zip).size } }));
    return { f, zip };
}

/** Studio's Python with the repo's add-on: code run in ROOT */
function python(code, args = [], env = {}) {
    return new Promise((resolve, reject) => {
        execFile(PY, ['-I', '-s', '-c', code, ...args], { env: { ...process.env, ...env, PYTHONUTF8: '1' }, windowsHide: true, encoding: 'utf8', timeout: 60e3 }, (err, stdout, stderr) => {
            if (err) reject(new Error(`${err.message}\n${stderr}`)); else resolve(stdout);
        });
    });
}
/** The app's helper runs with the built Python instead of the stub python.exe in the fake folder */
const realRun = (_py, args, o) => new Promise((resolve, reject) => {
    execFile(PY, args, { cwd: o.cwd, env: o.env, windowsHide: true, encoding: 'utf8', timeout: 60e3 }, (err, stdout, stderr) => {
        if (err) reject(new Error(`${err.message}\n${stderr}`)); else resolve({ code: 0, stdout, stderr });
    });
});

const STATUS_PY = `
import json, sys
from pathlib import Path
sys.path.insert(0, sys.argv[2])
from model3d_studio import jobs, upload
from model3d_studio.bundle import Bundle
bundle = Bundle(sys.argv[1])
jobs.know_versions(bundle)
out = {}
for folder in sorted(bundle.jobs.iterdir()):
    if not folder.is_dir() or not jobs.NAME_RE.match(folder.name):
        continue
    job = jobs.Job(folder)
    status = job.status
    zip_path = upload.finished_zip(bundle, job, verify=True)
    # studio.py show_jobs: a passed shot whose ZIP is gone is still in work
    out[folder.name] = {'status': 'working' if status == jobs.READY and not zip_path else status, 'zip': zip_path.name if zip_path else None}
print(json.dumps(out))
`;

test('golden: Job.status and finished_zip in Studio\'s Python and in the app agree on the same shots', { skip }, async () => {
    const root = fakeRoot();
    shot(root, 'p1_t001-1', { blend: false });
    shot(root, 'p1_t002-1');
    passed(root, 'p1_t003-1');
    passed(root, 'p1_t004-1', { outcome: 'problems' });
    fs.rmSync(passed(root, 'p1_t005-1').zip);
    const changed = passed(root, 'p1_t006-1');
    fs.writeFileSync(path.join(changed.f, 'work', 'p1_t006-1.blend'), 'edited since the check');
    shot(root, 'p1_t007-1', { video: false });
    shot(root, 'p1_t008-1', { facts: { schema: 1, package: 'p1_t008-1', qc_version: '0.8.0' } });
    shot(root, 'p1_t009-1', { facts: { schema: 2, package: 'p1_t009-1' } });
    fs.writeFileSync(passed(root, 'p1_t010-1').zip, 'same size other bytes!!');
    passed(root, 'p1_t011-1', { repair: true });
    shot(root, 'p1_t012-1', { facts: { schema: 1, package: 'p1_t012-1', min_tool_version: '9.0.0' } });
    const theirs = JSON.parse(await python(STATUS_PY, [root, ADDON]));
    const ours = Object.fromEntries((await createStudio({ root }).listVerified()).shots.map((s) => [s.package, { status: s.status, zip: s.zip ? s.zip.name : null }]));
    assert.deepEqual(ours, theirs);
});

test('golden: the helper swaps a new Studio in with Studio\'s own update._replace (app/previous, no journal left)', { skip }, async () => {
    const root = fakeRoot();
    const app = path.join(root, 'app');
    for (const n of ['addon', 'skills', 'scripts', 'sample', 'guide']) fs.mkdirSync(path.join(app, n), { recursive: true });
    fs.writeFileSync(path.join(app, 'studio.py'), '# old');
    const staging = path.join(app, '.update-new');
    for (const n of ['addon', 'skills', 'scripts', 'sample', 'guide']) fs.mkdirSync(path.join(staging, n), { recursive: true });
    fs.writeFileSync(path.join(staging, 'studio.py'), '# new');
    fs.writeFileSync(path.join(staging, 'version.json'), JSON.stringify({ tool: '0.8.0' }));
    const studio = createStudio({ root, run: realRun });
    const r = await studio.helper('swap', staging).catch((e) => ({ ok: false, details: e.message }));
    // the helper takes Studio's modules from app/addon (empty here): the add-on is named as for an install
    assert.equal(r.ok, false);
    const helperEnv = { MODEL3D_HELPER_ADDON: ADDON };
    const answer = JSON.parse((await python(fs.readFileSync(path.join(__dirname, '..', 'backend', 'studio', 'studio-helper.py'), 'utf8'), [root, 'swap', staging], helperEnv)).trim().split(/\r?\n/).pop());
    assert.deepEqual(answer, { ok: true });
    assert.equal(fs.readFileSync(path.join(app, 'studio.py'), 'utf8'), '# new');
    assert.equal(fs.readFileSync(path.join(app, 'previous', 'studio.py'), 'utf8'), '# old');
    for (const n of ['.update-new', '.update-old', '.update-spare', '.update-journal']) assert.ok(!fs.existsSync(path.join(app, n)), n);
    // a folder that is not one of the app's update folders is refused
    const bad = JSON.parse((await python(fs.readFileSync(path.join(__dirname, '..', 'backend', 'studio', 'studio-helper.py'), 'utf8'), [root, 'swap', path.join(root, 'tmp')], helperEnv)).trim().split(/\r?\n/).pop());
    assert.equal(bad.code, 'bad-folder');
});

test('golden: the upload mark goes into state.json when Studio does not hold the shot, else waits as mark-request.json', { skip, timeout: 60e3 }, async (t) => {
    const root = fakeRoot();
    const { f } = passed(root, 'p1_t001-1');
    // the add-on the helper reads: the repo's, copied where an installed Studio has it
    fs.cpSync(path.join(ADDON, 'model3d_studio'), path.join(root, 'app', 'addon', 'model3d_studio'), { recursive: true, filter: (s) => !s.includes('__pycache__') });
    // the source tree's packcheck.py stands in for Studio's shared/packcheck.py (build.py copies it in)
    fs.cpSync(path.join(ADDON, '..', 'shared'), path.join(root, 'app', 'shared'), { recursive: true, filter: (s) => !s.includes('__pycache__') });
    const studio = createStudio({ root, run: realRun });
    // Studio holds the shot: the lease of storage.writer, held by another Python
    const holder = require('child_process').spawn(PY, ['-I', '-s', '-c', `
import sys, time
sys.path.insert(0, sys.argv[1])
from model3d_studio import jobs, storage
with storage.writer(jobs.Job(sys.argv[2])):
    print('held', flush=True)
    sys.stdin.read()
`, path.join(root, 'app', 'addon'), f], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    t.after(() => { if (!holder.stdin.writableEnded) holder.stdin.end(); });
    await new Promise((resolve, reject) => { holder.stdout.once('data', resolve); holder.once('exit', () => reject(new Error('the lease holder ended'))); });
    const stale = await studio.helper('mark', 'p1_t001-1', 'website', '0'.repeat(64));
    assert.equal(stale.ok, false);
    assert.equal(fs.existsSync(path.join(f, 'work', 'mark-request.json')), false);
    const asked = await studio.helper('mark', 'p1_t001-1', 'website');
    assert.equal(asked.ok, true);
    assert.equal(asked.requested, true);
    const state = JSON.parse(fs.readFileSync(path.join(f, 'work', 'state.json'), 'utf8'));
    assert.equal(state.uploaded, undefined, 'Studio\'s state is not written while it holds the shot');
    const request = JSON.parse(fs.readFileSync(path.join(f, 'work', 'mark-request.json'), 'utf8'));
    assert.deepEqual(Object.keys(request).sort(), ['at', 'sha256', 'stamp', 'to', 'zip']);
    assert.equal(request.sha256, state.last.zip_sha256);
    let shot = (await studio.listVerified()).shots[0];
    assert.equal(shot.handedIn.pending, true, 'shown as handed in meanwhile');
    const ended = new Promise((r) => holder.once('exit', r));
    holder.stdin.end();
    await ended;
    // Studio closed: the request is written into its state
    await studio.applyMarks();
    assert.ok(!fs.existsSync(path.join(f, 'work', 'mark-request.json')));
    shot = (await studio.listVerified()).shots[0];
    assert.equal(shot.handedIn.to, 'website');
    assert.equal(shot.handedIn.pending, undefined);
    // the website's checks refused it afterwards: the mark goes, but only for the very ZIP that was refused
    await studio.helper('unmark', 'p1_t001-1', '0'.repeat(64));
    assert.ok((await studio.listVerified()).shots[0].handedIn);
    assert.equal((await studio.helper('unmark', 'p1_t001-1', state.last.zip_sha256)).ok, true);
    assert.equal((await studio.listVerified()).shots[0].handedIn, null);
});
