'use strict';

// studio.review (backend/studio/review.js): a task's latest Blender work into Studio, read-only ('review') or as a working shot
// linked to the task ('fix'), with a stub site, a stub download and a stub Studio (its import makes the shot folder).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createReview } = require('../backend/studio/review');
const { ApiError } = require('../backend/net/api');
const { failed } = require('../backend/shared/helpers');

const PKG = 'p1_t003-1';

function setup(t, { answers = {}, signedIn = true, python = true, blend = true, version = 'v1' } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d-review-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const probed = [];
    const downloaded = [];
    const opened = [];
    const sites = {};
    const imports = [];
    const api = {
        signedIn: () => signedIn,
        get: async (p) => { if (p.endsWith('/row')) return { projectId: 'p1' }; throw new ApiError(404, 'http-404'); },
        authed: async (p) => {
            probed.push(p);
            const status = answers[p] || 404;
            return new Response(status === 200 ? 'zip' : '{}', { status, headers: status === 200 ? { etag: `"${version}"`, 'content-disposition': `attachment; filename="${PKG}.zip"` } : {} });
        },
        gate: () => null
    };
    const download = async (_api, { path: p, dir, name, fallbackName, mark }) => {
        downloaded.push(p);
        assert.equal(mark, false, 'into Studio\'s folders: not marked as a file from the internet');
        if (p.includes('/claim') || /\/(download|package)$/.test(p) && p.includes('/work/')) throw new Error('a claiming address');
        const file = path.join(dir, name || fallbackName);
        fs.writeFileSync(file, p.endsWith('/source') ? 'video' : 'zip');
        return file;
    };
    const shots = () => {
        const jobs = path.join(root, 'jobs');
        if (!fs.existsSync(jobs)) return [];
        return fs.readdirSync(jobs).filter((n) => !n.startsWith('.')).map((n) => ({ package: n, site: sites[n] || null }));
    };
    const studio = {
        state: () => ({ python }),
        setup: async () => {},
        list: () => ({ shots: shots() }),
        setSite: (pkg, info) => { sites[pkg] = info; },
        open: async (pkg) => { opened.push(pkg); return { started: false }; },
        helper: async (cmd, zip, dest) => {
            assert.equal(cmd, 'import');
            imports.push({ zip: path.basename(zip), dest });
            const folder = path.join(dest, PKG);
            fs.mkdirSync(path.join(folder, 'model_3d'), { recursive: true });
            if (blend) fs.writeFileSync(path.join(folder, 'model_3d', `${PKG}.blend`), 'blend');
            return { ok: true, made: [PKG], there: [] };
        }
    };
    const review = createReview({ api, studio, root, download });
    return { root, review, probed, downloaded, opened, sites, imports, studioStub: studio, download };
}

test('review: the first address that gives the upload, never a claiming one; a read-only copy in jobs/.incoming, opened there', async (t) => {
    const s = setup(t, { answers: { '/g/work/tasks/t3/result': 403, '/dispatch/projects/p1/tasks/t3/result': 200 } });
    const out = await s.review.run({ org: 'g', taskId: 't3' });
    assert.deepEqual(s.probed, ['/g/work/tasks/t3/result', '/dispatch/projects/p1/tasks/t3/result']);
    assert.deepEqual(s.downloaded, ['/dispatch/projects/p1/tasks/t3/result']);
    assert.equal(out.ok, true);
    assert.equal(out.mode, 'review');
    assert.match(out.package, /^review-[0-9a-f]{12}\/p1_t003-1$/);
    assert.deepEqual(s.opened, [out.package]);
    assert.ok(fs.existsSync(path.join(s.root, 'jobs', '.incoming', ...out.package.split('/'), 'model_3d', `${PKG}.blend`)));
    assert.equal(fs.existsSync(path.join(s.root, 'jobs', PKG)), false, 'not a working shot');
    assert.deepEqual(fs.readdirSync(path.join(s.root, 'tmp')), [], 'the download is cleaned up');
    // the next review of the same task replaces the copy
    const again = await s.review.run({ org: 'g', taskId: 't3', mode: 'review' });
    assert.equal(again.package, out.package);
    assert.deepEqual(fs.readdirSync(path.join(s.root, 'jobs', '.incoming')), [out.package.split('/')[0]]);
});

test('review: the address the window names comes first; an upload without a Blender file says so', async (t) => {
    const s = setup(t, { answers: { '/team/review/tasks/t3/package': 200 }, blend: false });
    await assert.rejects(s.review.run({ org: 'g', taskId: 't3', url: '/team/review/tasks/t3/package' }), (e) => e.code === 'no-blend' && Boolean(e.zh && e.en));
    assert.deepEqual(s.probed, ['/team/review/tasks/t3/package']);
    assert.deepEqual(s.opened, []);
});

test('review: nothing to find, signed out, no Studio, bad input: refused in words', async (t) => {
    const none = setup(t);
    await assert.rejects(none.review.run({ org: 'g', taskId: 't3' }), (e) => e.code === 'no-upload' && Boolean(e.zh && e.en));
    assert.ok(none.probed.every((p) => !/\/work\/tasks\/[^/]+\/(download|package)$/.test(p)), 'never a claiming address');
    const out = setup(t, { signedIn: false });
    await assert.rejects(out.review.run({ org: 'g', taskId: 't3' }), (e) => e.code === 'offline-mode');
    assert.deepEqual(out.probed, []);
    await assert.rejects(setup(t, { python: false }).review.run({ org: 'g', taskId: 't3' }), (e) => e.code === 'no-studio');
    for (const bad of [{ org: 'g' }, { org: '../x', taskId: 't3' }, { org: 'g', taskId: 't3', mode: 'edit' }, { org: 'g', taskId: 't3', url: 'https://evil.test/x' }, { org: 'g', taskId: 't3', url: '/admin' }]) {
        await assert.rejects(setup(t).review.run(bad), (e) => e.status === 400 && Boolean(failed(e).hint.zh && failed(e).hint.en), JSON.stringify(bad));
    }
});

test('fix: a working shot in jobs/, linked to the task, named as a repair, with the source video, opened editable', async (t) => {
    const s = setup(t, { answers: { '/g/work/tasks/t3/result': 200 } });
    const out = await s.review.run({ org: 'g', taskId: 't3', mode: 'fix', code: 'T003' });
    assert.deepEqual(out, { ok: true, package: PKG, mode: 'fix', fresh: true, started: false });
    assert.deepEqual(s.opened, [PKG]);
    assert.ok(s.imports[0].dest.startsWith(path.join(s.root, 'tmp')), 'unpacked in tmp/ first, then moved into jobs/');
    assert.deepEqual(fs.readdirSync(path.join(s.root, 'tmp')), [], 'tmp/ cleaned up');
    assert.match(s.imports[0].zip, /-repair\.zip$/, 'Studio reads it as a fix of an upload');
    assert.equal(s.sites[PKG].taskId, 't3');
    assert.equal(s.sites[PKG].org, 'g');
    assert.equal(s.sites[PKG].mode, 'fix');
    assert.equal(s.sites[PKG].version, '"v1"');
    assert.deepEqual(s.downloaded, ['/g/work/tasks/t3/result', '/g/work/tasks/t3/source']);
    assert.ok(fs.existsSync(path.join(s.root, 'jobs', PKG, 'target', 'original.mp4')));
});

test('fix: a shot already in Studio opens as it is; a newer upload replaces it only when it holds no work of its own', async (t) => {
    // same upload: opened, nothing downloaded
    const s = setup(t, { answers: { '/g/work/tasks/t3/result': 200 } });
    await s.review.run({ org: 'g', taskId: 't3', mode: 'fix' });
    s.downloaded.length = 0;
    s.opened.length = 0;
    let out = await s.review.run({ org: 'g', taskId: 't3', mode: 'fix' });
    assert.equal(out.fresh, false);
    assert.equal(out.kept, undefined);
    assert.deepEqual(s.downloaded, []);
    assert.deepEqual(s.opened, [PKG]);

    // a newer upload, with the tasker's own work in Studio: kept, and said so
    s.sites[PKG].version = '"v0"';
    fs.mkdirSync(path.join(s.root, 'jobs', PKG, 'work'), { recursive: true });
    fs.writeFileSync(path.join(s.root, 'jobs', PKG, 'work', `${PKG}.blend`), 'my work');
    out = await s.review.run({ org: 'g', taskId: 't3', mode: 'fix' });
    assert.equal(out.kept, true);
    assert.ok(out.zh && out.en);
    assert.deepEqual(s.downloaded, []);
    assert.equal(fs.readFileSync(path.join(s.root, 'jobs', PKG, 'work', `${PKG}.blend`), 'utf8'), 'my work');

    // a newer upload and nothing of the tasker's own: downloaded again
    fs.rmSync(path.join(s.root, 'jobs', PKG, 'work'), { recursive: true });
    out = await s.review.run({ org: 'g', taskId: 't3', mode: 'fix' });
    assert.equal(out.fresh, true);
    assert.deepEqual(s.downloaded.filter((p) => p.endsWith('/result')), ['/g/work/tasks/t3/result']);
    assert.equal(s.sites[PKG].version, '"v1"');
});

test('Blender has another shot open: the answer asks to switch instead of opening over it', async (t) => {
    const s = setup(t, { answers: { '/g/work/tasks/t3/result': 200 } });
    const review = require('../backend/studio/review').createReview({
        api: { signedIn: () => true, get: async () => ({}), authed: async () => new Response('zip', { status: 200, headers: { etag: '"v1"' } }), gate: () => null },
        studio: { ...s.studioStub, open: async () => ({ askSwitch: true, current: 'other_shot-1', started: false }) },
        root: s.root, download: s.download
    });
    const out = await review.run({ org: 'g', taskId: 't3', mode: 'fix' });
    assert.equal(out.askSwitch, true);
    assert.equal(out.current, 'other_shot-1');
});

test('an admin or project reviewer with no work group: review and fix through the review desk\'s package, no workbench address', async (t) => {
    const task = 'p-20261217-0a0b0c0d-SH030';
    const s = setup(t, { answers: { [`/reviewer/tasks/${task}/package`]: 200 } });
    const out = await s.review.run({ org: '', taskId: task, mode: 'review', url: `/reviewer/tasks/${task}/package` });
    assert.equal(out.ok, true);
    assert.deepEqual(s.probed, [`/reviewer/tasks/${task}/package`]);
    assert.deepEqual(s.opened, [out.package]);
    // without the window's address: never a /<org>/work/… address with an empty group
    const s2 = setup(t, { answers: { [`/reviewer/tasks/${task}/package`]: 200 } });
    const fix = await s2.review.run({ taskId: task, mode: 'fix' });
    assert.equal(fix.ok, true);
    assert.ok(s2.probed.every((p) => !p.includes('/work/') && !p.startsWith('//')), s2.probed.join(' '));
    assert.ok(s2.probed.includes(`/reviewer/tasks/${task}/package`));
    assert.deepEqual(s2.opened, [PKG]);
    // a bad group is still refused
    await assert.rejects(s.review.run({ org: '../x', taskId: task }), (e) => e.status === 400);
});

test('review.list: the two review desks as one list, each row with its own package address; a desk that refuses is left out', async () => {
    const { reviewList } = require('../backend/team/reviewlist');
    const asked = [];
    const pages = {
        '/reviewer?status=pending': { page: 'reviewer', props: { items: [{ id: 'p-1-SH030', code: 'SH030', name: 'SH030', project: 'Film', worker: 'Tom', state: 'pending', revision: 1, zip: true, canReview: true }] } },
        '/team/review?status=pending': { page: 'reviewer', props: { items: [{ id: 'p-1-SH030', code: 'SH030' }, { id: 'p-1-SH050', code: 'SH050', state: 'pending', zip: false }] } }
    };
    const api = (refuse) => ({
        signedIn: () => true,
        page: async (p) => { asked.push(p); if (refuse.some((x) => p.startsWith(x))) throw new ApiError(403, 'no-access'); return pages[p] || { props: { items: [] } }; }
    });
    const both = await reviewList(api([]));
    assert.equal(both.allowed, true);
    assert.deepEqual(both.desks, ['reviewer', 'team']);
    assert.deepEqual(both.items.map((x) => [x.taskId, x.desk, x.url, x.file]), [
        ['p-1-SH030', 'reviewer', '/reviewer/tasks/p-1-SH030/package', true],
        ['p-1-SH050', 'team', '/team/review/tasks/p-1-SH050/package', false]
    ]);
    const leader = await reviewList(api(['/reviewer']));
    assert.deepEqual(leader.desks, ['team']);
    const tasker = await reviewList(api(['/reviewer', '/team/review']));
    assert.deepEqual(tasker, { allowed: false, desks: [], items: [] });
    asked.length = 0;
    assert.deepEqual(await reviewList({ signedIn: () => false, page: async (p) => { asked.push(p); return {}; } }), { allowed: false, desks: [], items: [] });
    assert.deepEqual(asked, [], 'signed out: nothing asked');
    await assert.rejects(reviewList(api([]), 'mine'), (e) => e.status === 400);
    await reviewList(api([]), 'approved');
    assert.ok(asked.includes('/reviewer?status=approved'));
});

test('probing asks HEAD (GET where HEAD is not answered); files come as transfers; imports and moves into jobs/ in Studio\'s queue', async (t) => {
    const s = setup(t, { answers: { '/g/work/tasks/t3/result': 200 } });
    const methods = [];
    const tracked = [];
    let inQueue = 0;
    let queued = 0;
    const api = {
        signedIn: () => true, get: async () => ({}), gate: () => null,
        authed: async (p, o) => { methods.push(`${o.method || 'GET'} ${p}`); return new Response(null, { status: (o.method === 'HEAD' ? 405 : 200), headers: { etag: '"v1"', 'content-disposition': `attachment; filename="${PKG}.zip"` } }); }
    };
    const studio = {
        ...s.studioStub,
        exclusive: async (work) => { queued += 1; inQueue += 1; try { return await work(); } finally { inQueue -= 1; } },
        helper: async (...a) => { assert.equal(inQueue, 1, 'the import runs in the queue'); return s.studioStub.helper(...a); }
    };
    const review = createReview({ api, studio, root: s.root, download: s.download, track: (name, work, signal) => { tracked.push(name); return work(signal, () => {}); } });
    const out = await review.run({ org: 'g', taskId: 't3', mode: 'fix' });
    assert.equal(out.package, PKG);
    assert.deepEqual(methods, ['HEAD /g/work/tasks/t3/result', 'GET /g/work/tasks/t3/result']);
    assert.deepEqual(tracked, [`${PKG}.zip`, 'original.mp4']);
    assert.equal(queued, 2, 'the import and the move into jobs/');
});

test('fix: a newer upload whose download fails leaves the shot in Studio as it was', async (t) => {
    const s = setup(t, { answers: { '/g/work/tasks/t3/result': 200 } });
    await s.review.run({ org: 'g', taskId: 't3', mode: 'fix' });
    s.sites[PKG].version = '"v0"';
    const review = createReview({ api: { signedIn: () => true, get: async () => ({}), gate: () => null, authed: async () => new Response(null, { status: 200, headers: { etag: '"v1"' } }) },
        studio: s.studioStub, root: s.root, download: async () => { throw new ApiError(0, 'network'); } });
    await assert.rejects(review.run({ org: 'g', taskId: 't3', mode: 'fix' }), (e) => e.status === 0);
    assert.ok(fs.existsSync(path.join(s.root, 'jobs', PKG, 'model_3d', `${PKG}.blend`)), 'the old copy is still there');
    assert.deepEqual(fs.readdirSync(path.join(s.root, 'tmp')), []);
});
