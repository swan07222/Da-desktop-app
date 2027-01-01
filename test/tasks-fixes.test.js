'use strict';

// Tasks, pay and handing in: what an upload asks and refuses, a returned task whose work is here, the reviewer's words for Studio, the
// USB copy, marks that no longer count, a full disk, and downloads that go on after a restart. The real modules on a temporary folder,
// with a stub site; what Studio's own Python does is run for real where its repository is built (as in studio-golden.test.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { createStudio } = require('../backend/studio/studio');
const { createWorkFlow } = require('../backend/work/workflow');
const { createTransfers } = require('../backend/transfers/transfers');
const { ApiError } = require('../backend/net/api');
const { need, str, said } = require('../backend/shared/helpers');
const studioRepo = require('../scripts/studio-dir');
const { answerOf: until, handlers, wait: sleep } = require('./kit');

const PKG = 'p1_t001-1';
const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
const stampOf = (p) => { const s = fs.statSync(p, { bigint: true }); return [path.basename(p), Number(s.size), `@@${s.mtimeNs}@@`]; };
const pyJson = (v) => JSON.stringify(v).replace(/"@@(\d+)@@"/g, '$1');

/**
 * Studio's folder with a stub Python, the site as a stub, and the work flow on them. w.row: the task's row; w.files: address → what a
 * download answers; w.asked: every address asked
 */
function world(t, { row = {}, max = 2 } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d tasks '));
    t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
    fs.mkdirSync(path.join(root, 'app', 'settings'), { recursive: true });
    fs.mkdirSync(path.join(root, 'app', 'blender', '5.3', 'python', 'bin'), { recursive: true });
    for (const f of ['blender.exe', '5.3/python/bin/python.exe']) fs.writeFileSync(path.join(root, 'app', 'blender', f), '');
    fs.writeFileSync(path.join(root, 'app', 'version.json'), JSON.stringify({ tool: '0.8.7', qc: '0.9.7', blender: '5.3.0' }));
    fs.writeFileSync(path.join(root, 'app', 'settings', 'installation'), 'abc123');
    for (const d of ['jobs', 'finished', 'tmp']) fs.mkdirSync(path.join(root, d));
    const w = { root, pid: 0, sent: [], helped: [], asked: [], forms: [], answers: {}, uploads: [], opened: [], settings: {}, full: false };
    // the ZIPs here are only { "pkg": … }; Studio's rule kept: only <shot>-repair.zip is a repair
    const unpack = () => {
        const jobs = path.join(root, 'jobs');
        const seen = path.join(jobs, '.unpacked.json');
        const done = fs.existsSync(seen) ? JSON.parse(fs.readFileSync(seen)) : {};
        const unpacked = {};
        const errors = [];
        for (const n of fs.readdirSync(jobs).filter((x) => /\.zip$/i.test(x)).sort()) {
            const s = fs.statSync(path.join(jobs, n));
            if (done[n]) continue;
            if (w.full) { errors.push({ zip: n, ok: false, zh: '磁盘空间不够，请清理后重试。', en: 'Free some disk space and try again.', details: '', code: 'disk-full' }); continue; }
            const { pkg } = JSON.parse(fs.readFileSync(path.join(jobs, n)));
            if (!fs.existsSync(path.join(jobs, pkg))) w.shot(pkg, { fix: /-repair\.zip$/i.test(n) });
            unpacked[n] = [pkg];
            done[n] = [s.size, Number(s.mtimeMs)];
        }
        fs.writeFileSync(seen, JSON.stringify(done));
        return { ok: true, jobs: [], unpacked, errors };
    };
    const run = async (_py, args) => {
        const command = args.slice(args.indexOf(root) + 1);
        w.helped.push(command);
        const answer = w.real ? await w.real(...command) : command[0] === 'unpack' ? unpack() : w.answers[command[0]] || { ok: true };
        return { code: 0, stdout: `${JSON.stringify(answer)}\n`, stderr: '' };
    };
    w.shot = (pkg = PKG, { work = null, site = null, fix = false, facts = null } = {}) => {
        const f = path.join(root, 'jobs', pkg);
        fs.mkdirSync(path.join(f, 'target'), { recursive: true });
        fs.writeFileSync(path.join(f, 'target', 'original.mp4'), 'video');
        fs.writeFileSync(path.join(f, 'start.blend'), 'start');
        if (fix) fs.mkdirSync(path.join(f, 'review'), { recursive: true });
        if (facts) fs.writeFileSync(path.join(f, 'job.json'), JSON.stringify(facts));
        if (work !== null || site) fs.mkdirSync(path.join(f, 'work'), { recursive: true });
        if (work !== null) fs.writeFileSync(path.join(f, 'work', `${pkg}.blend`), work);
        if (site) fs.writeFileSync(path.join(f, 'work', 'site.json'), JSON.stringify(site));
        return f;
    };
    /** A shot whose last check passed, its ZIP in finished/; mark(to): Studio's own upload mark on it */
    w.passed = (pkg = PKG, { site = SITE, fix = false, zip = `zip of ${pkg}` } = {}) => {
        const f = w.shot(pkg, { work: 'done', site, fix });
        const name = `${pkg}${fix ? '-repair' : ''}.zip`;
        const file = path.join(root, 'finished', name);
        fs.writeFileSync(file, zip);
        const last = {
            check: '1', outcome: 'passed', score: 4.5, zip: name, zip_sha256: sha(zip), zip_bytes: Buffer.byteLength(zip),
            stamp: { scene: stampOf(path.join(f, 'work', `${pkg}.blend`)), video: stampOf(path.join(f, 'target', 'original.mp4')), links: {}, qc: '0.9.7', repair: fix, installation: 'abc123' }
        };
        const write = (uploaded) => fs.writeFileSync(path.join(f, 'work', 'state.json'), pyJson({ links: {}, installation: 'abc123', last, uploaded }));
        write(null);
        const at = new Date(Date.now() - new Date().getTimezoneOffset() * 60e3).toISOString().slice(0, 16).replace('T', ' ');
        return { folder: f, file, sha: sha(zip), mark: (to = 'website', when = at) => write({ zip: name, stamp: stampOf(file).slice(1), at: when, to, sha256: sha(zip) }) };
    };
    w.kept = { studioPid: 0 };
    w.studio = createStudio({
        root, run, spawn: () => { throw new Error('a second Blender'); },
        keep: { get: () => w.pid, set: (_k, v) => { w.pid = v; }, isBlender: () => true }
    });
    const ses = w.session = new AbortController();
    w.row = { id: 't1', state: 'todo', pkg: PKG, zip: `${PKG}.zip`, claim: 'mine', code: 'T001', ...row };
    const api = {
        sessionSignal: () => w.session.signal, account: () => ({ id: 'a', orgId: 'g' }), page: async () => ({ props: { rows: w.rows || [] } }), signedIn: () => true,
        get: async (p) => {
            w.asked.push(p);
            if (w.offline) throw new ApiError(0, 'network', 'offline');
            if (p.endsWith('/row')) return { ...w.row, ...(w.rowOf ? w.rowOf(/\/tasks\/([^/]+)/.exec(p)[1]) : {}) };
            if (p.endsWith('/can-download.json')) return { ok: true, ...w.can };
            return { ok: true };
        },
        form: async (p, data) => { w.asked.push(p); w.forms.push([p, Object.fromEntries(data)]); return w.formAnswer || { ok: true, message: 'fine', done: '' }; },
        authed: async (p, init = {}) => {
            w.asked.push(p);
            if (w.onDownload) await w.onDownload(p, init);
            const mark = /\/marks\/([^/]+)$/.exec(p);
            if (mark) return w.picture === undefined ? new Response(JPEG) : w.picture === null ? new Response('', { status: 404 }) : new Response(w.picture);
            const body = JSON.stringify({ pkg: w.zipPkg || PKG, from: p });
            return new Response(body, { status: w.status || 200, headers: { 'content-length': String(body.length), ...(/\/(?:download|result)$/.test(p) && w.version ? { 'x-m3d-version': w.version } : {}) } });
        }
    };
    w.list = createTransfers({ max });
    t.after(() => w.list.reset());
    const ctx = w.ctx = {
        api, studio: w.studio, studioRoot: root, send: (...a) => w.sent.push(a), lang: () => 'en', T: () => ({ toStudio: 'in', toStudioFailed: 'failed' }),
        settings: { get: (k, d) => (k in w.settings ? w.settings[k] : d), set: (k, v) => { w.settings[k] = v; } },
        openShot: async (pkg) => { w.opened.push(pkg); return { started: false }; }, transferList: w.list, transferNote: () => {}, need, str, said,
        pickFile: async () => w.pick || '',
        transferStart: (kind, name, extra = {}, again = null) => w.list.start(kind, name, extra, { again }),
        startUpload: (...a) => { w.uploads.push(a); return { id: 'up' }; },
        // what an update waits for: how many copies run now
        during: async (why, work) => { assert.equal(why, 'transfer'); w.copies = (w.copies || 0) + 1; try { return await work(); } finally { w.copies -= 1; } }
    };
    Object.assign(ctx, createWorkFlow(ctx));
    void ses;
    w.end = async (id) => { await until(() => !['queued', 'running', 'retry'].includes(w.list.get(id).info.state)); return w.list.get(id).info; };
    w.get = async (id = 't1', o = {}) => w.end((await ctx.toStudio(id, 'x.zip', 'T001', o)).id);
    w.of = (pkg = PKG) => w.studio.list().shots.find((x) => x.package === pkg);
    w.review = (name) => { try { return fs.readFileSync(path.join(root, 'jobs', PKG, 'review', name), 'utf8'); } catch (_) { return null; } };
    w.previous = () => { try { return fs.readdirSync(path.join(root, 'previous-shots')); } catch (_) { return []; } };
    return w;
}
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const SITE = { taskId: 't1', org: 'g', code: 'T001', downloadedAt: '2026-01-01T00:00:00.000Z' };
const code = (c) => (e) => e.code === c && Boolean(e.zh) && Boolean(e.en);

// ---------- One download of a task at a time ----------

test('into Studio: asked again while it comes, the same transfer answers; an upload of the task, or another task, is not it', async (t) => {
    const w = world(t);
    let letGo;
    const held = new Promise((r) => { letGo = r; });
    w.onDownload = () => held;
    w.list.start('up', 'x.zip', { taskId: 't1' });
    const first = await w.ctx.toStudio('t1', 'x.zip', 'T001');
    assert.equal(w.list.get(first.id).info.kind, 'down');
    assert.equal((await w.ctx.toStudio('t1', 'x.zip', 'T001')).id, first.id);
    // two asked at the same moment are one as well
    const [a, b] = await Promise.all([w.ctx.toStudio('t2', 'y.zip', 'T002'), w.ctx.toStudio('t2', 'y.zip', 'T002')]);
    assert.equal(a.id, b.id);
    assert.notEqual(a.id, first.id);
    letGo();
    assert.equal((await w.end(first.id)).state, 'done');
});

// ---------- What an upload asks and refuses ----------

test('upload: a task nobody holds is asked about first, then taken by the upload; someone else\'s and an approved one are refused', async (t) => {
    const w = world(t, { row: { claim: 'none' } });
    w.passed();
    const h = handlers('../backend/handlers/work.js', w.ctx);
    const asks = await h['work.fromStudio']('t1', PKG);
    assert.equal(asks.ask, 'take');
    // (also read by someone who never had the task: not "again")
    assert.match(asks.en, /takes it for you\. If you had it before.*half/s);
    assert.match(asks.zh, /由你领取。如果你之前领取过.*减半/);
    assert.ok(asks.zh);
    assert.equal(w.uploads.length, 0, 'nothing is sent before the answer');
    assert.deepEqual(await h['work.fromStudio']('t1', PKG, { take: true }), { id: 'up' });
    assert.equal(w.uploads.length, 1);
    for (const [row, c] of [[{ claim: 'other', claimName: 'Li' }, 'not-yours'], [{ claim: 'mine', state: 'approved' }, 'approved'], [{ claim: 'mine', state: 'final' }, 'approved']]) {
        Object.assign(w.row, row);
        await assert.rejects(h['work.fromStudio']('t1', PKG, { take: true }), code(c));
    }
    assert.equal(w.uploads.length, 1);
});

test('upload by hand: "unchecked", then "take" are asked one after the other with a token; a yes to both sends it', async (t) => {
    const w = world(t, { row: { claim: 'none' } });
    w.pick = path.join(w.root, 'mine.zip');
    fs.writeFileSync(w.pick, 'anything');
    const h = handlers('../backend/handlers/work.js', w.ctx);
    const first = await h['work.upload']('t1');
    assert.deepEqual([first.ask, first.unchecked, first.name], ['unchecked', true, 'mine.zip']);
    const second = await h['work.upload']('t1', { confirm: first.token });
    assert.equal(second.ask, 'take');
    assert.equal(w.uploads.length, 0);
    await assert.rejects(h['work.upload']('t1', { confirm: first.token }), code('expired'), 'a token answers once');
    await assert.rejects(h['work.upload']('t2', { confirm: second.token }), code('expired'), 'and only for its task');
    assert.deepEqual(await h['work.upload']('t1', { confirm: second.token }), { id: 'up' });
    // nothing Studio said is about this file
    assert.deepEqual(w.uploads[0][4], { unchecked: true, studioOutcome: 'unchecked' });
});

test('upload: the ZIP that was returned, or waits for review, is never sent again; a new one is', async (t) => {
    const w = world(t);
    const zip = w.passed();
    w.row = { ...w.row, state: 'review', sub: { sha: zip.sha, size: 1 } };
    await assert.rejects(w.ctx.uploadFromStudio('g', 't1', PKG), (e) => e.code === 'same-zip' && /waits for review/.test(e.en));
    w.row.state = 'fix';
    await assert.rejects(w.ctx.uploadFromStudio('g', 't1', PKG), (e) => e.code === 'same-zip' && /returned/.test(e.en) && /退回/.test(e.zh));
    // a copy of it, picked by hand and not known to Studio any more
    fs.rmSync(path.join(w.root, 'jobs', PKG), { recursive: true });
    w.pick = path.join(w.root, 'copy.zip');
    fs.copyFileSync(zip.file, w.pick);
    w.row.sub.size = fs.statSync(w.pick).size;
    const { token } = await w.ctx.uploadByHand('g', 't1');
    await assert.rejects(w.ctx.uploadByHand('g', 't1', { confirm: token }), code('same-zip'));
    fs.writeFileSync(w.pick, 'another version');
    const again = await w.ctx.uploadByHand('g', 't1');
    assert.deepEqual(await w.ctx.uploadByHand('g', 't1', { confirm: again.token }), { id: 'up' });
});

test('upload by hand of Studio\'s own ZIP, or a copy of it, counts as handed in in Studio; an offline shot becomes the task\'s', async (t) => {
    for (const copy of [false, true]) {
        const w = world(t);
        const zip = w.passed(PKG, { site: null });
        w.pick = copy ? path.join(w.root, `${PKG} (1).zip`) : zip.file;
        if (copy) fs.copyFileSync(zip.file, w.pick);
        assert.deepEqual(await w.ctx.uploadByHand('g', 't1'), { id: 'up' }, 'no question: it passed');
        const [, , , after, fields, , pkg] = w.uploads[0];
        assert.deepEqual([fields.studioOutcome, fields.expectedZip, pkg], ['passed', zip.sha, PKG]);
        await after();
        assert.ok(w.helped.some((c) => c.join() === ['mark', PKG, 'website', zip.sha].join()));
        assert.equal(w.studio.siteOf(PKG).taskId, 't1');
        await w.studio.listVerified();
        assert.equal(w.of().handedIn.to, 'website');
    }
});

test('upload by hand: a name that only looks like a shot\'s ("final-2.zip") is fine; another shot of the project is not', async (t) => {
    const w = world(t);
    const send = async (name) => {
        w.pick = path.join(w.root, name);
        fs.writeFileSync(w.pick, name);
        const { token } = await w.ctx.uploadByHand('g', 't1');
        return w.ctx.uploadByHand('g', 't1', { confirm: token });
    };
    assert.deepEqual(await send('final-2.zip'), { id: 'up' });
    assert.deepEqual(await send(`${PKG}-repair (2).zip`), { id: 'up' });
    await assert.rejects(send('p1_t002-1.zip'), code('other-shot'));
});

test('an earlier refusal of a ZIP speaks for it until the site has it again', async (t) => {
    const w = world(t);
    const zip = w.passed(PKG, { site: { ...SITE, refusedZip: sha(`zip of ${PKG}`) } });
    await w.studio.listVerified();
    await w.ctx.uploadFromStudio('g', 't1', PKG);
    assert.equal(w.of().refused, true, 'the upload may still fail');
    const checked = await w.uploads[0][3]();
    assert.ok(w.of().handedIn);
    assert.ok(!w.of().refused);
    assert.deepEqual(w.studio.siteOf(PKG).sent.map((x) => x.sha), [zip.sha]);
    await checked({ state: 'done', ok: false, text: 'no' });
    assert.equal(w.of().refused, true);
    assert.equal(w.of().handedIn, null);
});

test('"Retry" of an upload whose task is nobody\'s now says so instead of taking it unasked', async (t) => {
    const w = world(t);
    w.passed();
    await w.ctx.uploadFromStudio('g', 't1', PKG);
    w.row.claim = 'none';
    await assert.rejects(w.uploads[0][5](), code('not-taken'));
    assert.equal(w.uploads.length, 1);
});

// ---------- Taking back, and marks that no longer count ----------

test('withdrawing takes the mark off, also Studio\'s own; the same ZIP may be sent again', async (t) => {
    const w = world(t, { row: { state: 'review' } });
    const zip = w.passed();
    zip.mark();
    w.row.sub = { sha: zip.sha };
    await w.studio.listVerified();
    assert.ok(w.of().handedIn);
    const h = handlers('../backend/handlers/work.js', w.ctx);
    w.formAnswer = { ok: false, message: 'Someone is reviewing it.' };
    assert.equal((await h['work.withdraw']('t1', 'sub-1')).ok, false);
    assert.ok(w.of().handedIn, 'refused: it stays handed in');
    w.formAnswer = { ok: true, message: 'Taken back.' };
    assert.deepEqual(await h['work.withdraw']('t1', 'sub-1'), { ok: true, message: 'Taken back.' });
    assert.deepEqual(w.forms.at(-1), ['/g/work/tasks/t1/withdraw', { submission: 'sub-1' }]);
    assert.equal(w.of().handedIn, null);
    assert.ok(!w.of().refused, 'taken back is not refused');
    assert.ok(w.helped.some((c) => c.join() === ['unmark', PKG, zip.sha].join()));
    w.row = { ...w.row, state: 'todo', sub: null };
    assert.deepEqual(await w.ctx.uploadFromStudio('g', 't1', PKG), { id: 'up' });
});

test('taken back on the website while the app was closed: found at sign-in; one sent again since stays handed in', async (t) => {
    const w = world(t);
    const zip = w.passed();
    zip.mark();
    const h = handlers('../backend/handlers/studio.js', w.ctx);
    const soon = new Date(Date.now() + 60e3).toISOString();
    w.rows = [{ ...w.row, state: 'review', sub: { sha: zip.sha }, history: { revisions: [{ withdrawnAt: soon }] } }];
    await h['studio.matchTasks']();
    assert.ok(w.of().handedIn, 'the site has this very ZIP now');
    w.rows = [{ ...w.row, state: 'todo', sub: null, history: { revisions: [{ withdrawnAt: soon }] } }];
    const { ask } = await h['studio.matchTasks']();
    assert.equal(w.of().handedIn, null);
    assert.deepEqual(ask.map((x) => x.package), [PKG], 'offered for uploading again');
});

test('when Studio closes: marks it still shows for a ZIP the site refused, or that was taken back, go; a missing one is written', async (t) => {
    for (const [site, want] of [[{ refusedZip: true }, 'unmark'], [{ takenBack: true }, 'unmark'], [{ sent: true }, 'mark']]) {
        const w = world(t);
        const zip = w.passed();
        const key = Object.keys(site)[0];
        w.studio.updateSite(PKG, { [key]: key === 'sent' ? [{ sha: zip.sha, at: '' }] : zip.sha });
        if (want === 'unmark') zip.mark();
        w.pid = process.pid;
        await w.studio.applyMarks();
        assert.equal(w.helped.length, 0, 'never while Studio is open');
        w.pid = 0;
        await w.studio.applyMarks();
        assert.deepEqual(w.helped, [want === 'mark' ? ['mark', PKG, 'website', zip.sha] : ['unmark', PKG, zip.sha]]);
        // done: nothing more at the next close
        zip.mark();
        if (want === 'mark') { w.helped = []; await w.studio.applyMarks(); assert.equal(w.helped.length, 0); }
    }
});

// ---------- USB ----------

test('USB: a website task\'s shot copied to a stick is not handed in on the website; an offline shot is; both are told where', async (t) => {
    const w = world(t);
    w.passed(PKG).mark('E:');
    w.passed('p1_t002-1', { site: null }).mark('E:');
    await w.studio.listVerified();
    assert.equal(w.of().handedIn, null);
    assert.equal(w.of().copied.to, 'E:');
    assert.equal(w.of('p1_t002-1').handedIn.to, 'E:');
    assert.equal(w.of('p1_t002-1').copied, undefined);
    assert.deepEqual(await w.ctx.uploadFromStudio('g', 't1', PKG), { id: 'up' });
});

test('USB: an update waits for the copy, also when it fails', async (t) => {
    const w = world(t);
    w.passed();
    const h = handlers('../backend/handlers/studio.js', w.ctx);
    let during = 0;
    w.real = async () => { during = w.copies; return { ok: true }; };
    await h['studio.handIn']('E:\\', [PKG]);
    assert.deepEqual([during, w.copies], [1, 0]);
    w.real = async () => { throw new Error('pulled out'); };
    await assert.rejects(h['studio.handIn']('E:\\', [PKG]));
    assert.equal(w.copies, 0);
});

test('a passed ZIP that could not be read once is not taken for a missing one: it is read again, by itself and when it is uploaded', async (t) => {
    const w = world(t);
    const { sha } = w.passed();
    const open = fs.createReadStream;
    let held = true;
    t.mock.method(fs, 'createReadStream', (...a) => {
        if (!held || !String(a[0]).endsWith('.zip')) return open.apply(fs, a);
        return open.call(fs, path.join(w.root, 'nothing-here')); // (another program holds it: the read fails)
    });
    const later = [];
    const { setTimeout: real } = globalThis;
    t.mock.method(globalThis, 'setTimeout', (f, ms, ...a) => { if (ms !== 10e3) return real(f, ms, ...a); later.push(f); return { unref() {} }; });
    w.studio.list();
    await until(() => later.length === 1);
    const seen = w.of();
    assert.deepEqual([seen.status, seen.zip.verifying], ['ready', true]);
    assert.equal(later.length, 1, 'not read over and over');
    await assert.rejects(w.ctx.uploadFromStudio('g', 't1', PKG), code('zip-unread'));
    held = false;
    for (const f of later) f();
    w.studio.list();
    await until(() => w.of().zip.sha256 === sha);
    assert.deepEqual(await w.ctx.uploadFromStudio('g', 't1', PKG), { id: 'up' });
});

test('USB: the sticks of every Studio are listed the same way, and only the shots shown are copied; one the website has stays handed in', async (t) => {
    const w = world(t);
    const zip = w.passed();
    zip.mark();
    const h = handlers('../backend/handlers/studio.js', w.ctx);
    w.answers.drives = { ok: true, drives: [{ root: 'E:\\', name: 'E: KINGSTON' }, 'F:\\', { root: 'nonsense' }] };
    assert.deepEqual(await h['studio.drives'](), [{ root: 'E:\\', name: 'E: KINGSTON' }, { root: 'F:\\', name: 'F:' }]);
    await h['studio.handIn']('E:\\', [PKG, 'p1_t002-1']);
    assert.deepEqual(w.helped.at(-1), ['hand-in', 'E:', PKG, 'p1_t002-1']);
    zip.mark('E:'); // what Studio writes for the stick
    assert.equal(w.of().handedIn.to, 'website');
    for (const bad of [['E:\\', []], ['E:\\', 'p1_t001-1'], ['E:\\', ['../x']], ['C:\\Windows', [PKG]]]) await assert.rejects(h['studio.handIn'](...bad), code_bad);
});
const code_bad = (e) => e.code === 'bad-request';

// ---------- Which tasks are offered ----------

test('after sign-in only this person\'s own tasks are linked or offered, and "Not now" is remembered for that ZIP only', async (t) => {
    const w = world(t);
    w.passed('p1_t002-1', { site: null });
    w.shot('p1_t003-1');
    const zip = w.passed();
    const h = handlers('../backend/handlers/studio.js', w.ctx);
    w.rows = [
        { ...w.row }, { id: 't2', pkg: 'p1_t002-1', state: 'todo', claim: 'mine', code: 'T002' },
        { id: 't3', pkg: 'p1_t003-1', state: 'todo', claim: 'none', code: 'T003' }
    ];
    let out = await h['studio.matchTasks']();
    assert.deepEqual(out.link.map((x) => x.package), ['p1_t002-1'], 'a free task is not one to link');
    assert.deepEqual(out.ask.map((x) => x.package), [PKG]);
    await h['studio.askedUpload'](PKG);
    assert.deepEqual((await h['studio.matchTasks']()).ask, []);
    // checked again: a new ZIP of the same name
    w.passed(PKG, { zip: 'a newer ZIP' });
    out = await h['studio.matchTasks']();
    assert.deepEqual(out.ask.map((x) => x.package), [PKG]);
    // the very ZIP that was returned is not offered
    w.passed(PKG, { fix: true, zip: 'returned one' });
    w.rows[0] = { ...w.row, state: 'fix', sub: { sha: sha('returned one') } };
    assert.deepEqual((await h['studio.matchTasks']()).ask, []);
    void zip;
});

// ---------- A returned task ----------

const REVIEW = { reasons: '镜头、姿势', at: '2026-12-26T08:00:00.000Z', note: [{ text: '脚在 ' }, { text: '00:12.30', sec: 12.3 }, { text: ' 穿地\n第二点' }], marks: [{ id: 'm1', t: 1.2, note: '看脚' }, { id: 'm2', t: 3, note: '' }] };

test('returned: the work it was made from stays here and gets the reviewer\'s words and pictures; nothing is downloaded', async (t) => {
    const w = world(t);
    const zip = w.passed();
    zip.mark();
    fs.writeFileSync(path.join(zip.folder, 'work', `${PKG}.blend`), 'WORK GOES ON');
    w.row = { ...w.row, state: 'fix', zip: `${PKG}-repair.zip`, sub: { sha: zip.sha }, review: REVIEW };
    w.pid = process.pid; // also with this shot open in Studio
    fs.writeFileSync(path.join(w.root, 'app', 'settings', 'now.json'), JSON.stringify({ package: PKG, step: 'work' }));
    const end = await w.get();
    assert.equal(end.state, 'done', end.text);
    assert.deepEqual([end.already, end.notes, w.opened], [true, true, [PKG]]);
    assert.equal(fs.readFileSync(path.join(zip.folder, 'work', `${PKG}.blend`), 'utf8'), 'WORK GOES ON');
    assert.ok(!w.asked.some((p) => /\/(download|package|result)$/.test(p)), 'no download');
    assert.deepEqual(w.previous(), []);
    assert.equal(w.of().fix, true);
    assert.equal(w.review('notes.txt'), 'The reviewer asks for changes (镜头、姿势):\n脚在 00:12.30 穿地\n第二点\nPicture 1, 1.20 s: 看脚\nPicture 2, 3.00 s: see the picture\n');
    assert.deepEqual(fs.readFileSync(path.join(zip.folder, 'review', 'mark-1.jpg')), JPEG);
    assert.match(w.of().notes, /第二点/, 'the app shows them too');
    assert.equal(w.of().site.returnedAt, REVIEW.at, 'which return they are of (the Studio page asks for a newer one\'s)');
    // opened again: nothing is written twice, until the reviewer changes it
    fs.appendFileSync(path.join(zip.folder, 'review', 'notes.txt'), 'x');
    assert.equal((await w.get()).notes, undefined);
    assert.match(w.review('notes.txt'), /x$/);
    w.row.review = { ...REVIEW, at: '2026-12-26T09:00:00.000Z', note: [{ text: 'changed' }], marks: [] };
    assert.equal((await w.get()).notes, true);
    assert.match(w.review('notes.txt'), /changed/);
    assert.equal(w.review('mark-1.jpg'), null, 'the pictures of what was changed go');
});

test('returned again: the words of the earlier return are kept aside, and a picture that did not come is asked for next time', async (t) => {
    const w = world(t);
    const zip = w.passed(PKG, { site: { ...SITE, mode: 'fix', returned: { sha: sha('v1'), at: 'then', pictures: 0 }, sent: [{ sha: sha('v2'), at: '' }] }, fix: true });
    fs.writeFileSync(path.join(zip.folder, 'review', 'notes.txt'), 'first return');
    w.row = { ...w.row, state: 'fix', sub: { sha: sha('v2') }, review: REVIEW };
    w.picture = null;
    assert.equal((await w.get()).notes, true);
    assert.match(w.review('notes.txt'), /^1\.20 s: 看脚$/m, 'no picture is spoken of when there is none');
    const aside = path.join(zip.folder, 'work', 'earlier-review');
    assert.equal(fs.readFileSync(path.join(aside, fs.readdirSync(aside)[0], 'notes.txt'), 'utf8'), 'first return');
    w.picture = undefined;
    assert.equal((await w.get()).notes, true);
    assert.match(w.review('notes.txt'), /^Picture 1, 1\.20 s: 看脚$/m);
    assert.equal(fs.readdirSync(aside).length, 1);
});

test('returned, made elsewhere: the site\'s upload is fetched with the reviewer\'s words, and the copy here kept aside', async (t) => {
    const w = world(t, { row: { state: 'fix', zip: `${PKG}-repair.zip` } });
    w.shot(PKG, { work: 'OLD WORK', site: SITE });
    w.row.sub = { sha: sha('made on another PC') };
    w.row.review = REVIEW;
    w.version = '2';
    w.can = { version: 2 };
    const end = await w.get();
    assert.equal(end.state, 'done', end.text);
    assert.equal(fs.readFileSync(path.join(end.setAside, 'work', `${PKG}.blend`), 'utf8'), 'OLD WORK');
    assert.match(w.review('notes.txt'), /看脚/);
    assert.equal(w.of().fix, true);
    // the next click opens that copy, by the site's number of the upload
    w.asked = [];
    assert.equal((await w.get()).already, true);
    assert.ok(!w.asked.some((p) => p.endsWith('/download')));
    // and returned once more from another PC: fetched again
    w.can = { version: 3 };
    w.version = '3';
    w.row.sub = { sha: sha('v3') };
    fs.rmSync(path.join(w.root, 'jobs', '.unpacked.json'));
    assert.equal((await w.get()).already, undefined);
    assert.ok(w.asked.some((p) => p.endsWith('/download')));
});

test('returned, with the shot here from offline work: linked, and handled the same way', async (t) => {
    const w = world(t, { row: { state: 'fix', zip: `${PKG}-repair.zip`, review: REVIEW } });
    const zip = w.passed(PKG, { site: null });
    w.row.sub = { sha: zip.sha };
    const end = await w.get();
    assert.deepEqual([end.state, end.linked, end.notes], ['done', true, true]);
    assert.equal(w.studio.siteOf(PKG).taskId, 't1');
    assert.match(w.review('notes.txt'), /看脚/);
    // an offline copy that has nothing to do with what was returned: set aside, not sent back as the fix
    const v = world(t, { row: { state: 'fix', zip: `${PKG}-repair.zip`, sub: { sha: sha('x') } } });
    v.shot(PKG, { work: 'OFFLINE' });
    v.can = { version: 1 };
    v.version = '1';
    const got = await v.get();
    assert.equal(fs.readFileSync(path.join(got.setAside, 'work', `${PKG}.blend`), 'utf8'), 'OFFLINE');
});

test('"Take" pressed twice at once with the shot here from offline work: the first press goes on, and that work is kept aside, not lost sight of', async (t) => {
    const w = world(t, { row: { state: 'fix', zip: `${PKG}-repair.zip`, sub: { sha: sha('x') } } });
    w.shot(PKG, { work: 'OFFLINE' });
    w.can = { version: 1 };
    w.version = '1';
    const [a, b] = await Promise.all(['first.zip', 'second.zip'].map((name) => w.ctx.toStudio('t1', name, 'T001', { take: true })));
    assert.equal(a.id, b.id);
    const end = await w.end(a.id);
    assert.equal(end.state, 'done', end.text);
    assert.equal(fs.readFileSync(path.join(end.setAside, 'work', `${PKG}.blend`), 'utf8'), 'OFFLINE');
    assert.equal(w.asked.filter((p) => p.endsWith('/download')).length, 1);
});

test('no answer from the site: the copy here opens as it is', async (t) => {
    const w = world(t);
    w.passed();
    w.offline = true;
    assert.equal((await w.get()).already, true);
    assert.deepEqual(w.opened, [PKG]);
});

test('a copy here that lost its video is fetched again, also when the site does not say how the task stands', async (t) => {
    for (const answer of ['fails', 'empty']) {
        const w = world(t);
        const f = w.shot(PKG, { site: SITE });
        fs.rmSync(path.join(f, 'target', 'original.mp4'));
        assert.equal(w.of().lacks, 'video');
        const { get } = w.ctx.api;
        w.ctx.api.get = async (p) => {
            if (!p.endsWith('/row')) return get(p);
            if (answer === 'fails') throw new ApiError(500, 'x', 'no');
            return null;
        };
        const end = await w.get();
        assert.equal(end.state, 'done', end.text);
        assert.equal(end.already, undefined, 'fetched, not opened as it was');
        assert.equal(w.of().lacks || '', '');
        assert.equal(w.studio.siteOf(PKG).taskId, 't1');
        assert.deepEqual(w.opened, [PKG]);
    }
});

test('an upload that waits for review comes from its own address, not as the starter ZIP again', async (t) => {
    const w = world(t, { row: { state: 'review', zip: `${PKG}-repair.zip`, sub: { sha: sha('mine') } } });
    const end = await w.get();
    assert.equal(end.state, 'done', end.text);
    assert.deepEqual(w.asked.filter((p) => /\/(download|package|result)$/.test(p)), ['/g/work/tasks/t1/result']);
});

test('waiting for review with no upload of its own on the site: the task\'s ZIP comes; any other refusal is the end of it', async (t) => {
    const w = world(t, { row: { state: 'review' } });
    const none = (status) => (p) => { if (p.endsWith('/result')) throw new ApiError(status, 'x', 'no'); };
    w.onDownload = none(404);
    assert.equal((await w.get()).state, 'done');
    assert.deepEqual(w.asked.filter((p) => /\/(download|package|result)$/.test(p)), ['/g/work/tasks/t1/result', '/g/work/tasks/t1/download']);
    const v = world(t, { row: { state: 'review' } });
    v.onDownload = none(403);
    assert.equal((await v.get()).state, 'failed');
    assert.deepEqual(v.asked.filter((p) => /\/(download|package|result)$/.test(p)), ['/g/work/tasks/t1/result']);
});

test('a ZIP of the same name left in jobs/ by an earlier try is put aside: the new one keeps the name Studio reads', async (t) => {
    const w = world(t);
    fs.writeFileSync(path.join(w.root, 'jobs', `${PKG}.zip`), 'left over');
    const end = await w.get();
    assert.equal(end.state, 'done', end.text);
    assert.equal(path.basename(end.path), `${PKG}.zip`);
    assert.deepEqual(fs.readdirSync(path.join(w.root, 'jobs')).filter((n) => n.endsWith('.zip')), [`${PKG}.zip`]);
    assert.deepEqual(w.previous().map((n) => fs.readFileSync(path.join(w.root, 'previous-shots', n), 'utf8')), ['left over']);
    // a shot's ZIP in Studio's folder is not marked as a file from the internet (Windows: <file>:Zone.Identifier)
    assert.throws(() => fs.readFileSync(`${end.path}:Zone.Identifier`), 'no mark on a ZIP in jobs/');
});

test('Studio is open on another shot: the shot is there, and the switch is asked for, not made', async (t) => {
    const w = world(t);
    w.ctx.openShot = async () => ({ askSwitch: true, current: 'p1_t005-1' });
    Object.assign(w.ctx, createWorkFlow(w.ctx));
    for (const already of [undefined, true]) {
        const end = await w.get();
        assert.deepEqual([end.state, end.already, end.opened, end.askSwitch, end.current], ['done', already, false, true, 'p1_t005-1']);
    }
});

test('what is carried on after a restart: a download the network cut off stays on the list, one that was refused or stopped does not', async (t) => {
    const w = world(t);
    const kept = new Map();
    Object.assign(w.ctx, { rememberPending: (k, v) => kept.set(k, v), forgetPending: (k) => kept.delete(k) });
    Object.assign(w.ctx, createWorkFlow(w.ctx));
    const ends = async (err) => { w.onDownload = () => { throw err; }; const { state } = await w.get(); return [state, [...kept.values()].splice(0).map((x) => x.taskId)]; };
    assert.deepEqual(await ends(new ApiError(403, 'x', 'no')), ['failed', []]);
    assert.deepEqual(await ends(Object.assign(new Error('stopped'), { stopped: true })), ['stopped', []]);
    // the same at the next sign-in, when the site is asked about the task first
    const entry = { studio: true, taskId: 't1', group: 'g', name: 'x.zip', code: 'T001' };
    kept.set('k', entry);
    await w.ctx.resumeToStudio({ ...entry, group: 'other' }, 'k');
    w.offline = true;
    await w.ctx.resumeToStudio(entry, 'k');
    assert.deepEqual([...kept.keys()], ['k'], 'another group\'s, or no network: later');
    w.offline = false;
    w.ctx.api.get = async () => { throw new ApiError(404, 'x', 'gone'); };
    await w.ctx.resumeToStudio(entry, 'k');
    assert.equal(kept.size, 0);
});

test('Take with the shot here already takes the task first; opening it does not', async (t) => {
    const w = world(t, { row: { claim: 'none' } });
    w.passed();
    await w.get();
    assert.equal(w.forms.length, 0);
    await w.get('t1', { take: true });
    assert.deepEqual(w.forms, [['/g/work/tasks/t1/claim', { action: 'take' }]]);
    w.formAnswer = { ok: false, message: 'You already have 5 shots.' };
    await assert.rejects(w.get('t1', { take: true }), (e) => e.zh === 'You already have 5 shots.' && e.en === e.zh);
    // someone else was quicker, or the site does not answer: nothing opens as if the task were taken now
    w.opened.length = 0;
    Object.assign(w.row, { claim: 'other', claimName: 'Li Wei' });
    await assert.rejects(w.get('t1', { take: true }), (e) => e.code === 'not-yours' && /^Li Wei took this task just now/.test(e.en) && /^Li Wei 刚刚领取了/.test(e.zh));
    w.offline = true;
    await assert.rejects(w.get('t1', { take: true }), (e) => e.code === 'network');
    assert.deepEqual(w.opened, []);
    // looking at the copy takes nothing, and needs no site
    await w.get();
    assert.deepEqual(w.opened, [PKG]);
});

// ---------- A leader's own fix ----------

test('a fix a team leader made goes back to the team\'s review desk; the project desk takes none', async (t) => {
    const w = world(t);
    w.passed(PKG, { site: { ...SITE, desk: 'team' }, fix: true });
    assert.deepEqual(await w.ctx.uploadFromStudio('g', 't1', PKG), { id: 'up' });
    assert.equal(w.uploads[0][7], '/team/review/tasks/t1');
    assert.ok(!w.asked.some((p) => p.endsWith('/row')), 'the task is someone else\'s: its claim is not asked about');
    await w.uploads[0][3]();
    await w.studio.listVerified();
    await assert.rejects(w.ctx.uploadFromStudio('g', 't1', PKG), code('same-zip'));
    w.studio.updateSite(PKG, { desk: 'reviewer', sent: [] });
    await assert.rejects(w.ctx.uploadFromStudio('g', 't1', PKG), code('no-desk-upload'));
});

test('"Fix in Studio" from the team\'s desk remembers that desk; the leader\'s own upload is not called a newer one', async (t) => {
    const { createReview } = require('../backend/studio/review');
    const w = world(t);
    const head = { version: '4', sha: '' };
    const api = {
        ...w.ctx.api, gate: () => null,
        authed: async (p) => {
            w.asked.push(p);
            return p.startsWith('/team/review/') ? new Response('', { status: 200, headers: { 'x-m3d-version': head.version, 'x-content-sha256': head.sha, 'content-disposition': `attachment; filename="${PKG}.zip"` } }) : new Response('', { status: 404 });
        }
    };
    const studio = { ...w.studio, open: async (pkg) => { w.opened.push(pkg); return { started: true }; }, helper: async (command, _zip, dest) => { assert.equal(command, 'import'); fs.cpSync(w.shot('p1_t001-1', { fix: true }), path.join(dest, PKG), { recursive: true }); fs.rmSync(path.join(w.root, 'jobs', PKG), { recursive: true }); return { ok: true, made: [PKG], there: [] }; } };
    const review = createReview({ api, studio, root: w.root, download: async (_api, { dir, fallbackName }) => { const f = path.join(dir, fallbackName); fs.writeFileSync(f, 'zip'); return f; } });
    const url = '/team/review/tasks/t1/package';
    assert.equal((await review.run({ org: 'g', taskId: 't1', code: 'T001', url, mode: 'fix' })).fresh, true);
    assert.deepEqual([w.studio.siteOf(PKG).desk, w.studio.siteOf(PKG).mode, w.studio.siteOf(PKG).version], ['team', 'fix', '4']);
    // fixed, checked and handed in: the site's newest upload is this very ZIP
    const zip = w.passed(PKG, { site: w.studio.siteOf(PKG), fix: true });
    Object.assign(head, { version: '5', sha: zip.sha });
    assert.equal((await review.run({ org: 'g', taskId: 't1', url, mode: 'fix' })).kept, undefined);
    head.sha = sha('someone else\'s');
    assert.equal((await review.run({ org: 'g', taskId: 't1', url, mode: 'fix' })).kept, true, 'a newer one of someone else is told');
    // a copy an earlier version of the app fetched learns its desk; a tasker's own returned task is of no desk
    const { desk: _desk, ...old } = w.studio.siteOf(PKG);
    for (const [site, desk] of [[old, 'team'], [{ ...old, returned: { sha: sha('back') } }, undefined]]) {
        w.studio.setSite(PKG, site);
        await review.run({ org: 'g', taskId: 't1', url, mode: 'fix' });
        assert.equal(w.studio.siteOf(PKG).desk, desk);
    }
});

test('an unpacked offline batch keeps the reviewer\'s notes that lie beside its shots', async (t) => {
    const w = world(t);
    const stick = path.join(w.root, 'stick');
    for (const pkg of [PKG, 'p1_t002-1']) {
        fs.mkdirSync(path.join(stick, pkg, 'target'), { recursive: true });
        fs.writeFileSync(path.join(stick, pkg, 'target', 'original.mp4'), 'video');
        fs.writeFileSync(path.join(stick, pkg, 'start.blend'), 'start');
    }
    fs.mkdirSync(path.join(stick, '_review', PKG), { recursive: true });
    fs.writeFileSync(path.join(stick, '_review', PKG, '说明.txt'), '\uFEFFT001\r\n\r\n说明: 看脚\r\n');
    fs.writeFileSync(path.join(stick, '_review', PKG, 'mark-1.jpg'), JPEG);
    fs.writeFileSync(path.join(stick, '先读我.txt'), 'x');
    const out = await w.studio.add([stick]);
    assert.deepEqual([out.added.sort(), out.errors], [[PKG, 'p1_t002-1'], []]);
    assert.deepEqual([w.of().fix, w.of('p1_t002-1').fix], [true, false]);
    assert.match(w.of().notes, /看脚/);
    assert.ok(fs.existsSync(path.join(w.root, 'jobs', PKG, 'review', 'mark-1.jpg')));
    // the same batch again: nothing new
    assert.deepEqual((await w.studio.add([path.join(stick, PKG)])).there, [PKG]);
});

// ---------- A full disk, and going on after a restart ----------

test('a full disk: only that is said, the ZIP goes and no pile is left; the old copy is back in place', async (t) => {
    for (const there of [false, true]) {
        const w = world(t, { row: { state: 'fix', zip: `${PKG}-repair.zip`, sub: { sha: sha('x') } } });
        w.can = { version: 1 };
        if (there) w.shot(PKG, { work: 'MINE', site: SITE });
        w.full = true;
        const end = await w.get();
        assert.equal(end.state, 'failed');
        assert.deepEqual([end.text, end.hint.en], ['', 'The disk is full, so the shot could not go into Studio. Free some space, then try again.']);
        assert.deepEqual(fs.readdirSync(path.join(w.root, 'jobs')).filter((n) => n.endsWith('.zip')), []);
        assert.deepEqual(w.previous(), []);
        if (there) assert.equal(fs.readFileSync(path.join(w.root, 'jobs', PKG, 'work', `${PKG}.blend`), 'utf8'), 'MINE');
    }
});

test('a download into Studio cut off by quitting goes on at the next sign-in, unless the task is no longer this person\'s', async (t) => {
    const { createTransferFlow } = require('../backend/transfers/transferflow');
    const flowOf = (w) => {
        const electron = { app: {}, Notification: { isSupported: () => false }, shell: {}, dialog: {}, powerSaveBlocker: { start: () => 1, stop: () => {} } };
        const settings = { site: () => 'https://site.test', get: w.ctx.settings.get, set: w.ctx.settings.set };
        const ctx = { ...w.ctx, settings, icon: () => null, notifyOn: () => false, refreshTray: () => {}, T: () => ({}) };
        Object.assign(ctx, createTransferFlow(ctx, electron));
        t.after(() => ctx.transferList.reset());
        ctx.transferNote = () => {};
        return Object.assign(ctx, createWorkFlow(ctx));
    };
    for (const claim of ['mine', 'none']) {
        const w = world(t);
        const before = flowOf(w);
        // still coming when the app is closed
        const coming = new Promise((reached) => {
            w.onDownload = (_p, { signal }) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); reached(); });
        });
        await before.toStudio('t1', 'x.zip', 'T001');
        await coming;
        assert.deepEqual(Object.values(w.settings.pendingDownloads).map((x) => [x.taskId, x.studio]), [['t1', true]]);
        // started again: the same settings, nothing running
        w.onDownload = null;
        w.row.claim = claim;
        const next = flowOf(w);
        next.resumePending();
        if (claim === 'mine') {
            await until(() => next.transferList.list().some((x) => x.taskId === 't1' && x.state === 'done'));
            assert.equal(w.studio.siteOf(PKG).taskId, 't1');
            assert.deepEqual(w.opened, [], 'not opened by itself');
        } else {
            await until(() => Object.keys(w.settings.pendingDownloads).length === 0);
            assert.deepEqual(next.transferList.list(), [], 'downloading would take the task');
        }
        assert.deepEqual(w.settings.pendingDownloads, {});
    }
});

// ---------- Held next to Studio's own Python ----------

const ADDON = path.join(studioRepo.dir, 'addon');
const PY = (() => {
    const dir = path.join(studioRepo.built(), 'blender');
    try {
        for (const d of fs.readdirSync(dir).sort()) {
            const p = path.join(dir, d, 'python', 'bin', 'python.exe');
            if (/^\d/.test(d) && fs.existsSync(p)) return p;
        }
    } catch (_) { /* none */ }
    return '';
})();
const skip = !PY && 'no built Studio Python (Da-ybstudio)';
const python = (code, args = [], env = {}) => new Promise((resolve, reject) => {
    execFile(PY, ['-I', '-s', '-c', code, ...args], { env: { ...process.env, ...env, PYTHONUTF8: '1' }, windowsHide: true, encoding: 'utf8', timeout: 60e3 },
        (err, stdout, stderr) => (err ? reject(new Error(`${err.message}\n${stderr}`)) : resolve(stdout)));
});
const helper = async (root, ...args) => JSON.parse((await python(fs.readFileSync(path.join(__dirname, '..', 'backend', 'studio', 'studio-helper.py'), 'utf8'), [root, ...args], { MODEL3D_HELPER_ADDON: ADDON })).trim().split(/\r?\n/).pop());

test('golden: shots without a video, long titles, a damaged state.json and review notes read as in Studio', { skip }, async (t) => {
    const w = world(t);
    const own = (facts) => ({ schema: 1, ...facts });
    const noVideo = (pkg, facts) => { const f = w.shot(pkg, { work: 'w', facts: own({ package: pkg, ...facts }) }); fs.rmSync(path.join(f, 'target'), { recursive: true }); return f; };
    noVideo('p1_t001-1', { no_video: true });
    noVideo('p1_t002-1', {});
    noVideo('p1_t003-1', { no_video: 'yes' });
    w.shot('p1_t004-1', { facts: own({ package: 'p1_t004-1', title: '字'.repeat(300) }) });
    w.shot('p1_t005-1', { facts: own({ package: 'p1_t005-1', blender: 'x'.repeat(101) }) });
    for (const [pkg, backup] of [['p1_t006-1', true], ['p1_t007-1', false]]) {
        const zip = w.passed(pkg);
        const file = path.join(zip.folder, 'work', 'state.json');
        if (backup) fs.copyFileSync(file, `${file}.bak`);
        fs.writeFileSync(file, '{ "last": ');
    }
    const notes = w.shot('p1_t008-1', { fix: true, facts: own({ package: 'p1_t008-1', notes: ' first ' }) });
    fs.writeFileSync(path.join(notes, 'review', 'b.txt'), '\uFEFFsecond\n');
    fs.writeFileSync(path.join(notes, 'review', 'a.txt'), '一\n二');
    const ours = Object.fromEntries((await w.studio.listVerified()).shots.map((s) => [s.package, [s.status, s.notes]]));
    const theirs = JSON.parse(await python(`
import json, sys
from pathlib import Path
sys.path.insert(0, sys.argv[2])
from model3d_studio import jobs, upload
from model3d_studio.bundle import Bundle
bundle = Bundle(sys.argv[1])
jobs.know_versions(bundle)
print(json.dumps({f.name: [upload.status_of(bundle, jobs.Job(f)), jobs.Job(f).notes] for f in sorted(bundle.jobs.iterdir()) if jobs.NAME_RE.match(f.name)}))
`, [w.root, ADDON]));
    assert.deepEqual(ours, theirs);
    assert.deepEqual([ours['p1_t001-1'][0], ours['p1_t002-1'][0], ours['p1_t006-1'][0], ours['p1_t007-1'][0]], ['working', 'broken', 'ready', 'broken']);
});

test('golden: Studio reads the reviewer\'s lines as one request each, with their moments, and the first as an introduction', { skip }, async () => {
    const { noteLines } = require('../backend/studio/reviewnotes');
    for (const lang of ['zh', 'en']) {
        const lines = noteLines(REVIEW, lang, [true, true]);
        const found = JSON.parse(await python(`
import json, sys
sys.path.insert(0, sys.argv[1])
from model3d_studio import notes
print(json.dumps([[r['text'], notes.note_range(r['text'], 1, 480, 24)] for r in notes.requests(sys.argv[2])]))
`, [ADDON, lines.join('\n')]));
        assert.deepEqual(found.map((x) => x[0]), lines.slice(1), lang);
        assert.deepEqual(found.map((x) => x[1]), [[296, 296], null, [29, 29], [73, 73]], lang);
    }
});

test('golden: the USB copy takes the named shots only, one the website has too; a full disk is told apart', { skip }, async (t) => {
    const w = world(t);
    w.passed(PKG).mark('website');
    w.passed('p1_t002-1', { site: null });
    w.passed('p1_t003-1', { site: null });
    w.shot('p1_t004-1', { work: 'not checked' });
    // (a folder stands in for the stick: hand-in only builds the path from what it is given)
    const code = fs.readFileSync(path.join(__dirname, '..', 'backend', 'studio', 'studio-helper.py'), 'utf8');
    const stick = path.join(w.root, 'stick');
    fs.mkdirSync(stick);
    const out = JSON.parse((await python(code, [w.root, 'hand-in', stick, PKG, 'p1_t002-1', 'p1_t004-1'], { MODEL3D_HELPER_ADDON: ADDON })).trim().split(/\r?\n/).pop());
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.deepEqual(out.done.map((x) => x.package), [PKG, 'p1_t002-1']);
    assert.deepEqual(out.left, ['p1_t004-1']);
    assert.deepEqual(fs.readdirSync(out.folder).filter((n) => n.endsWith('.zip')), [`${PKG}.zip`, 'p1_t002-1.zip']);
    const said = JSON.parse(await python(`${code.split('\ntry:\n    answer(main')[0]}
from model3d_studio.job_archive import no_space
print(json.dumps([stopped(no_space('x')), stopped(Stop('a', 'b'))]))
`, [w.root, 'x'], { MODEL3D_HELPER_ADDON: ADDON }));
    assert.deepEqual(said.map((x) => x.code), ['disk-full', undefined]);
    assert.equal((await helper(w.root, 'unmark', PKG, sha(`zip of ${PKG}`))).ok, true);
});

test('a task that came with its video only: its Blender file is picked, or comes with the coordinator\'s version', async (t) => {
    const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
    const { addShots, addBlend } = require('../backend/studio/addshots');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d-blend-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const jobs = path.join(root, 'jobs');
    const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
    const lacks = (n) => !fs.existsSync(path.join(jobs, n, 'start.blend'));
    const bare = (n) => { put(path.join(jobs, n, 'target', 'original.mp4'), 'video'); put(path.join(jobs, n, 'work', 'site.json'), '{"taskId":"t1"}'); };
    bare('p1_t001-1');
    const text = put(path.join(root, 'notes.blend'), 'not a blender file');
    await assert.rejects(addBlend(jobs, 'p1_t001-1', text, lacks), (e) => e.code === 'not-blend' && Boolean(e.zh && e.en));
    const blend = put(path.join(root, 'mine.blend'), 'BLENDER-v504');
    await addBlend(jobs, 'p1_t001-1', blend, lacks);
    assert.equal(fs.readFileSync(path.join(jobs, 'p1_t001-1', 'start.blend'), 'utf8'), 'BLENDER-v504');
    await assert.rejects(addBlend(jobs, 'p1_t001-1', blend, lacks), (e) => e.code === 'has-blend', 'never written over');
    // the coordinator's folder of the same shot, with its Blender file: it takes the place of the bare one and keeps the task
    bare('p1_t002-1');
    const came = path.join(root, 'stick', 'p1_t002-1');
    put(path.join(came, 'target', 'original.mp4'), 'video 2'); put(path.join(came, 'start.blend'), 'BLENDER-v504');
    const out = await addShots(jobs, [came], { running: () => false, unpack: async () => [], lacks });
    assert.deepEqual([out.added, out.errors], [['p1_t002-1'], []]);
    assert.ok(fs.existsSync(path.join(jobs, 'p1_t002-1', 'start.blend')));
    assert.equal(fs.readFileSync(path.join(jobs, 'p1_t002-1', 'work', 'site.json'), 'utf8'), '{"taskId":"t1"}');
    assert.equal(fs.readdirSync(path.join(root, 'previous-shots')).filter((n) => !n.endsWith('.pending')).length, 1, 'the bare one is kept aside');
});

test('"Opening Studio…" lasts until Studio itself says it is there, in every language of Windows', async (t) => {
    const { createStudioOpen } = require('../backend/studio/studioopen');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d-opening-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
    const openFile = path.join(root, 'open.json');
    const told = [];
    const w = { open: false, live: null, out: { started: true, pid: process.pid } };
    const studio = {
        settings: root, siteOf: () => null, list: () => ({ shots: [] }), readNow: () => null, running: () => w.open, unsure: () => false, live: () => w.live,
        open: async (pkg) => { w.open = true; if (pkg) fs.writeFileSync(openFile, '{}'); return w.out; }
    };
    const it = createStudioOpen({ api: { post: async () => ({}) }, studio, send: (type, data) => { if (type === 'studio-opening') told.push(data.state); }, activeAccount: () => false, refreshTray() {}, show() {} });
    await it.openShot(PKG);
    await sleep(1700); // (this very process has a window title or none, whatever Windows calls that)
    assert.deepEqual(told, ['starting'], 'Blender runs, its window is not there yet');
    fs.rmSync(openFile);
    await until(() => told.length > 1);
    assert.deepEqual(told.splice(0), ['starting', 'ready'], 'Studio took the shot');
    // without a shot, and with one while Studio is busy with something else: its heartbeat says the window is there
    for (const pkg of ['', PKG]) {
        await it.openShot(pkg);
        await sleep(900);
        assert.deepEqual(told, ['starting']);
        w.live = { busy: null };
        await until(() => told.length > 1);
        assert.deepEqual(told.splice(0), ['starting', 'ready']);
        w.live = null;
    }
    // Blender ended while it started
    await it.openShot(PKG);
    w.open = false;
    await until(() => told.length > 1);
    assert.deepEqual(told.splice(0), ['starting', 'failed']);
});

test('another program has the number of the last Blender: nobody is told Studio is open, and it does not "close" onto a task', () => {
    const { createStudioOpen } = require('../backend/studio/studioopen');
    const told = [];
    const shared = [];
    let front = 0;
    const w = { open: true, unsure: true };
    const studio = {
        settings: '', siteOf: () => ({ taskId: 't1' }), list: () => ({ shots: [{ package: PKG, status: 'ready', site: { taskId: 't1' } }] }), readNow: () => null,
        running: () => w.open, unsure: () => w.unsure, live: () => null
    };
    const it = createStudioOpen({
        api: { post: async (_p, body) => { shared.push(body); return {}; } }, studio, send: (type, data) => { if (type !== 'studio-now') told.push([type, data]); },
        activeAccount: () => true, refreshTray() {}, show() { front += 1; }
    });
    // the app starts: what the last Studio wrote is still there, and a program has its number now
    it.watched({ package: PKG });
    it.lookAtStudio();
    assert.deepEqual([it.nowState().open, told], [false, []], 'Windows has not said yet what it is');
    Object.assign(w, { open: false, unsure: false });
    it.lookAtStudio();
    assert.deepEqual([it.nowState().open, told, front], [false, [], 0], 'not Blender: the window stays where it is');
    // really Blender (the app that opened it has quit since): said, and its end leads to the task
    w.open = true;
    it.lookAtStudio();
    assert.deepEqual([it.nowState().open, told.splice(0)], [true, [['studio', { running: true, changed: true }]]]);
    w.open = false;
    it.lookAtStudio();
    assert.deepEqual([told.map(([type]) => type), told[1][1], front], [['studio', 'open'], { screen: 'tasks', taskId: 't1', package: PKG, next: 'upload' }, 1]);
});

test('a ZIP the site makes as it sends it has no length: at its end the progress says all of it is here', async (t) => {
    const { download } = require('../backend/transfers/files');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d-nolength-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
    const body = Buffer.alloc(17_000, 7);
    const api = { site: () => 'http://127.0.0.1:1', authed: async () => new Response(new ReadableStream({ start(c) { c.enqueue(body.subarray(0, 1000)); c.enqueue(body.subarray(1000)); c.close(); } }), { headers: { 'Content-Type': 'application/zip' } }) };
    const told = [];
    const file = await download(/** @type {any} */ (api), { path: '/x', dir, name: 'a.zip', signal: new AbortController().signal, onProgress: (have, total) => told.push([have, total]) });
    assert.equal(fs.statSync(file).size, body.length);
    assert.deepEqual(told.at(-1), [body.length, body.length]);
});

test('golden: ZIPs brought by hand: the coordinator\'s completes a task that has its video only; one that is no use is not kept', { skip }, async (t) => {
    const w = world(t);
    w.real = (...command) => helper(w.root, ...command);
    const jobs = path.join(w.root, 'jobs');
    const stick = path.join(w.root, 'stick');
    fs.mkdirSync(stick);
    // a website task: its video only, linked to the task
    const bare = path.join(jobs, PKG);
    for (const d of ['target', 'work']) fs.mkdirSync(path.join(bare, d), { recursive: true });
    fs.writeFileSync(path.join(bare, 'target', 'original.mp4'), 'video');
    fs.writeFileSync(path.join(bare, 'work', 'site.json'), JSON.stringify({ taskId: 't1', org: 'g', code: 'T001' }));
    await python(`
import sys, zipfile
from pathlib import Path
stick = Path(sys.argv[1])
def make(name, files):
    with zipfile.ZipFile(stick / name, 'w') as z:
        for k, v in files.items(): z.writestr(k, v)
make('p1_t001-1.zip', {'p1_t001-1/target/original.mp4': 'video', 'p1_t001-1/start.blend': 'BLENDER-v504 start'})
make('p1_t002-1.zip', {'p1_t002-1/target/original.mp4': 'video 2', 'p1_t002-1/start.blend': 'BLENDER-v504 two'})
make('holiday.zip', {'beach/a.jpg': 'x'})
(stick / 'p1_t003-1.zip').write_bytes(b'PK not really a zip')
`, [stick]);
    assert.equal(w.studio.list().shots[0].lacks, 'blend');
    const out = await w.studio.add([PKG, 'p1_t002-1', 'holiday', 'p1_t003-1'].map((n) => path.join(stick, `${n}.zip`)));
    assert.deepEqual(out.added, [`${PKG}.zip`, 'p1_t002-1.zip'], JSON.stringify(out.errors));
    assert.deepEqual(out.errors.map((e) => e.zip).sort(), ['holiday.zip', 'p1_t003-1.zip']);
    for (const e of out.errors) assert.ok(e.zh && e.en, JSON.stringify(e));
    const list = w.studio.list();
    assert.deepEqual(list.shots.map((s) => [s.package, s.status, s.lacks || '', s.site?.taskId || '']), [[PKG, 'new', '', 't1'], ['p1_t002-1', 'new', '', '']]);
    assert.deepEqual([list.zips, list.zipErrors], [[], {}], 'nothing is left to complain about');
    assert.deepEqual(fs.readdirSync(stick).sort(), ['holiday.zip', 'p1_t001-1.zip', 'p1_t002-1.zip', 'p1_t003-1.zip'], 'the person\'s own files stay');
});

test('a ZIP Studio cannot use is kept when it may work another time, and can be removed from the list', async (t) => {
    const w = world(t);
    const stick = path.join(w.root, 'stick');
    fs.mkdirSync(stick);
    const jobs = path.join(w.root, 'jobs');
    const of = { 'a.zip': { passing: true }, 'b.zip': { code: 'disk-full' }, 'c.zip': { conflicts: [PKG] }, 'd.zip': {} };
    for (const n of Object.keys(of)) fs.writeFileSync(path.join(stick, n), n);
    w.real = async (command) => (command === 'unpack' ? { ok: true, unpacked: {}, errors: fs.readdirSync(jobs).filter((n) => of[n]).map((n) => ({ zip: n, ok: false, zh: `${n} 不行。`, en: `${n} is no use.`, ...of[n] })) } : { ok: true });
    const out = await w.studio.add(Object.keys(of).map((n) => path.join(stick, n)));
    assert.deepEqual([out.added, out.errors.length], [['a.zip', 'b.zip', 'c.zip'], 4]);
    assert.deepEqual(fs.readdirSync(jobs).filter((n) => n.endsWith('.zip')), ['a.zip', 'b.zip', 'c.zip']);
    // another one later: those that were there already are not told again
    fs.writeFileSync(path.join(stick, 'e.zip'), 'e');
    of['e.zip'] = { passing: true };
    assert.deepEqual((await w.studio.add([path.join(stick, 'e.zip')])).errors.map((e) => e.zip), ['e.zip']);
    // nothing could be tried at all: said once
    w.real = async () => ({ ok: false, code: 'busy', zh: '另一个窗口正在解压。', en: 'Another window is unpacking.' });
    fs.writeFileSync(path.join(stick, 'f.zip'), 'f');
    const none = await w.studio.add([path.join(stick, 'f.zip')]);
    assert.deepEqual([none.added, none.errors.map((e) => e.en)], [['f.zip'], ['Another window is unpacking.']]);
    for (const n of ['e.zip', 'f.zip']) fs.rmSync(path.join(jobs, n));
    const binned = [];
    const h = handlers('../backend/handlers/studio', { ...w.ctx, T: () => ({}) }, { dialog: {}, shell: { trashItem: async (p) => { binned.push(path.basename(p)); fs.rmSync(p); } } });
    assert.deepEqual(await h['studio.remove']('a.zip'), { ok: true });
    await assert.rejects(h['studio.remove']('../stick/b.zip'), (e) => e.status === 400);
    assert.deepEqual([binned, w.studio.list().zips], [['a.zip'], ['b.zip', 'c.zip']]);
});
