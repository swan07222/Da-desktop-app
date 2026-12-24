'use strict';

// Run only through site-trial.ps1. No production URL or account inputs.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { createApi, ApiError } = require('../../backend/net/api');
const { setTimeout: pause } = require('node:timers/promises');
const { version } = require('../../package.json');
const results = process.env.TRIAL_RESULTS || '';
const admin = new URL(process.env.MODEL3D_TEST_DATABASE_URL || '');
assert(admin.hostname === '127.0.0.1' && admin.username === 'trial' && admin.port && admin.pathname === '/postgres');
assert(process.env.NODE_ENV === 'test' && results);
const website = createRequire(path.join(process.env.TRIAL_SITE || '', 'package.json'));
const { createDatabase } = website('./backend/tests/helpers/database');
const { startSite } = website('./backend/tests/helpers/site');
const db = website('./backend/src/core/db');
const { insertAll } = website('./backend/src/core/db/document');
const { passwordFields } = website('./backend/src/modules/accounts/people/passwords');
const { generate } = website('./backend/scripts/seed-scale');
const count = Number(process.argv[2]), rounds = Number(process.argv[3]);
assert(Number.isInteger(count) && count >= 8 && count <= 1000);
assert(Number.isInteger(rounds) && rounds >= 1 && rounds <= 10);
const seconds = Number(process.argv[4] || 0);
assert(Number.isInteger(seconds) && seconds >= 0 && seconds <= 300);
const profile = process.argv[6] === '1';
const largeUploads = process.argv[5] === '1';
const desktopPages = process.env.TRIAL_DESKTOP_PAGES === '1';
const workUrl = (url) => desktopPages && url.startsWith('/g/work') ? url + (url.includes('?') ? '&' : '?') + 'deskList=1' : url;
const WebSocket = website('ws');
const sockets = [];
const password = crypto.randomBytes(20).toString('hex');
const now = new Date().toISOString();
const project = 'p-trial-001';
const task = code => project + '-' + code;
const route = code => '/g/work/tasks/' + task(code);
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const totalStaff = Math.max(2, 2 * Math.floor(count / 10));
const workers = count - totalStaff;
const people = Array.from({ length: count }, (_, i) => ({
    id: 'person' + i, role: i < workers ? 'tasker_online' : i % 2 ? 'review' : 'dispatch',
    code: 'T' + String(i + 1).padStart(3, '0'), i, conversation: '', mentions: new Set(), uploadHints: 0
}));
const crew = people.slice(0, workers);
const reviewers = people.filter(p => p.role === 'review');
const report = { created: now, desktop: version, users: count, workers, reviewers: reviewers.length,
    dispatchers: totalStaff - reviewers.length, rounds, phases: {}, errors: /** @type {object[]} */ ([]), requests: 0, peakRequests: 0 };
let active = 0, base = '';
const pack = p => Buffer.concat([Buffer.from('PK trial ' + p.id), Buffer.alloc(128 * 1024, p.i)]);
const codeForReview = p => 'R' + p.i;
const clients = new Map();
function client(p) {
    let value = null;
    const api = createApi({
        version, site: () => base, lang: () => p.i % 2 ? 'zh' : 'en',
        store: { save: v => { value = v; }, load: () => value, clear: () => { value = null; } },
        async fetch(url, options) {
            assert.equal(new URL(url).origin, base);
            report.requests++;
            report.peakRequests = Math.max(report.peakRequests, ++active);
            try { return await fetch(url, options); } finally { active--; }
        }
    });
    clients.set(p.id, api);
    return api;
}

async function seed(pool, folder) {
    const dir = path.join(folder, 'data', 'projects', project);
    fs.mkdirSync(dir, { recursive: true });
    const fields = await passwordFields(password);
    const accounts = people.map(p => ({
        id: p.id, email: p.id + '@x.test', name: p.id, status: 'active', nameSet: true, roles: [p.role],
        createdAt: now, lastLoginAt: now, ...fields,
        ...(p.i < workers ? { orgId: 'g', teamId: 'team' + Math.floor(p.i / 8) } : {})
    }));
    const teams = crew.filter(p => p.i % 8 === 0).map(p => ({
        id: 'team' + Math.floor(p.i / 8), name: 'Team ' + p.i, leaderId: p.id, orgId: 'g'
    }));
    await insertAll(pool, 'accounts', { accounts, teams });
    const state = generate({ projects: 10, shots: 200, groups: 1, workers, seed: 7 });
    state.projects.push({ id: project, title: 'Local trial', createdAt: now, orgIds: ['g'] });
    const shot = code => ({ id: task(code), code, name: code, projectId: project, createdAt: now,
        orgId: 'g', assignee: 'g', durationSec: 5, submissions: [] });
    for (const p of [...crew, { id: 'race', i: 0, code: 'RACE' }]) {
        const file = p.code + '-pack.zip';
        fs.writeFileSync(path.join(dir, file), pack(p));
        state.tasks.push({ ...shot(p.code), package: { file } });
    }
    for (const [n, p] of reviewers.entries()) {
        const code = codeForReview(p), file = code + '-v1.zip', workerId = crew[n].id;
        const bytes = pack(p);
        fs.writeFileSync(path.join(dir, file), bytes);
        state.tasks.push({ ...shot(code), claim: { memberId: workerId, at: now, via: 'claim' },
            submissions: [{ id: 'sub-' + code, name: file, file, size: bytes.length, workerId, createdAt: now,
                status: 'active', version: 'v1', versionSeq: 1, sha256: sha(bytes) }] });
    }
    await insertAll(pool, 'state', state);
    report.shots = state.tasks.length;
    const config = { orgs: [{ id: 'g', name: 'G', workerIds: ['g'] }], siteUrl: '', adminEmails: [], superAdmins: [] };
    fs.writeFileSync(path.join(folder, 'config.json'), JSON.stringify(config));
    fs.writeFileSync(path.join(folder, 'secrets.json'), JSON.stringify({ sessionSecret: crypto.randomBytes(32).toString('hex'), workers: [] }));
}

/** Nearest-rank percentile (0 < q <= 1) of samples already sorted ascending */
const percentile = (sorted, q) => Math.round(sorted[Math.ceil(sorted.length * q) - 1]);

async function sampleServer(peak) {
    const r = await fetch(base + '/metrics', { signal: AbortSignal.timeout(5000), redirect: 'error' });
    assert.equal(r.status, 200);
    const lines = (await r.text()).split('\n');
    const metric = key => Number(lines.find(l => l.startsWith(key + ' '))?.slice(key.length + 1));
    peak.rssMiB = Math.max(peak.rssMiB, Math.ceil(metric('model3d_memory_bytes{kind="rss"}') / 1048576));
    peak.dbConnections = Math.max(peak.dbConnections, metric('model3d_db_pool_connections{state="total"}'));
    report.poolMax = metric('model3d_db_pool_connections{state="max"}');
    assert.equal(report.poolMax, Number(process.env.MODEL3D_DB_POOL_MAX || 10));
    peak.dbWaiting = Math.max(peak.dbWaiting, metric('model3d_db_pool_connections{state="waiting"}'));
    assert(Object.values(peak).every(Number.isFinite));
    const delay = metric('model3d_event_loop_delay_seconds{quantile="1"}');
    if (Number.isFinite(delay)) peak.maxLoopMs = Math.max(peak.maxLoopMs || 0, Math.round(delay * 1000));
    peak.samples = (peak.samples || 0) + 1;
}

async function phase(name, users, fn, repetitions = 1, width = users.length) {
    const t = performance.now(), times = [], before = report.requests;
    const peak = { rssMiB: 0, dbConnections: 0, dbWaiting: 0 };
    let failed = 0, running = true, sampleError;
    const monitor = async () => {
        while (running) {
            await sampleServer(peak);
            if (running) await pause(100);
        }
    };
    const observation = ['resume uploads', 'refresh sessions', 'mixed pages'].includes(name)
        ? monitor().catch(err => { sampleError = err; }) : null;
    for (let round = 0; round < repetitions; round++) {
        for (let i = 0; i < users.length; i += width) {
            await Promise.all(users.slice(i, i + width).map(async p => {
                const start = performance.now();
                try { await fn(p, clients.get(p.id), round); }
                catch (e) {
                    failed++;
                    if (report.errors.length < 25) report.errors.push({
                        phase: name, user: p.id, status: e.status, code: e.code, line: e.stack?.split('\n').find(l => l.includes('site-users.js:'))?.trim(),
                        reason: e.code === 'ERR_ASSERTION' ? e.message.split('\n')[0].slice(0, 110) : e.name
                    });
                } finally { times.push(performance.now() - start); }
            }));
        }
    }
    times.sort((a,b) => a-b);
    report.phases[name] = { actions: times.length, requests: report.requests - before, failed, p50ms: percentile(times, .5),
        p95ms: percentile(times, .95), maxMs: percentile(times, 1), elapsedMs: Math.round(performance.now() - t) };
    running = false;
    if (observation) {
        await observation;
        if (sampleError) throw sampleError;
        report.phases[name].peak = peak;
    }
    console.log(name, JSON.stringify(report.phases[name]));
    if (failed) throw new Error(name + ' failed for ' + failed + ' actions');
}

async function exercise(pool, folder) {
    await phase('sign in', people, async p => {
        const { account } = await client(p).login(p.id + '@x.test', password);
        assert.equal(account?.id, p.id);
    }, 1, 6);
    const identity = async (p, api) => assert.equal((await api.me()).id, p.id);
    await phase('account identity', people, identity);
    await phase('live connections', people, async (p, api) => {
        const ws = new WebSocket(base.replace('http:', 'ws:') + '/live/ws', {
            headers: { ...api.clientHeaders(), authorization: 'Bearer ' + api.accessToken() }, handshakeTimeout: 15000
        });
        sockets.push(ws);
        ws.on('message', raw => {
            const payload = JSON.parse(raw.toString());
            if (payload.event === 'chat.mention') p.mentions.add(payload.data.id);
            if (payload.event === 'work' && payload.data?.uploads && payload.data.org === 'g') p.uploadHints++;
        });
        ws.on('error', () => { report.socketErrors = (report.socketErrors || 0) + 1; });
        await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    });
    const claim = (api, code, action) => api.form(route(code) + '/claim', new URLSearchParams({ action }));
    const winners = [];
    await phase('shared shot contention', crew, async (p, api) => {
        try { if ((await claim(api, 'RACE', 'take')).ok) winners.push(p); }
        catch (e) { if (e.status !== 409) throw e; }
    });
    const owner = async () => (await pool.query('SELECT claimed_by FROM shots WHERE id=$1', [task('RACE')])).rows[0].claimed_by;
    assert.equal(winners.length, 1, 'One acknowledged claim');
    assert.equal(await owner(), winners[0].id);
    report.contestedWinners = winners.length;
    assert((await claim(clients.get(winners[0].id), 'RACE', 'release')).ok);
    assert(!(await owner()));
    await phase('individual claims', crew, async (p, api) => assert((await claim(api, p.code, 'take')).ok));
    const verifyClaims = async () => {
        const rows = (await pool.query('SELECT id,claimed_by FROM shots WHERE project_id=$1', [project])).rows;
        const saved = new Map(rows.map(r => [r.id, r.claimed_by]));
        for (const p of crew) assert.equal(saved.get(task(p.code)), p.id);
        report.confirmedOwners = workers;
    };
    await verifyClaims();
    await phase('mixed pages', people, async (p, api, r) => {
        const pages = p.role === 'review' ? ['/reviewer', '/reviewer/reasons'] :
            p.role === 'dispatch' ? ['/dispatch', '/dispatch/projects/' + project] : ['/g/work', p.i % 8 ? '/g/work?tab=todo' : '/briefs', '/account'];
        const url = pages[r % pages.length];
        const result = await api.page(workUrl(url));
        assert(result.props && result.page);
        if (url.startsWith('/g/work')) {
            const rows = result.props.rows;
            const ownRow = rows.find(row => row.id === task(p.code));
            assert.equal(ownRow?.claim, 'mine');
            assert.notEqual(ownRow.payMinor, null);
            assert(rows.every(row => row.claim !== 'other' || row.payMinor === null));
            assert(rows.every(row => !row.id.startsWith(project + '-T') || row.id === ownRow.id || row.claim === 'other'));
            assert(result.props.mine.open >= 1);
        }
    }, rounds);
    // A numeric page opts into the bounded workbench. Legacy clients still receive all active rows.
    const reader = clients.get(crew[0].id);
    const all = (await reader.page('/g/work')).props.rows;
    const paged = [];
    for (let n = 1; n <= Math.ceil(all.length / 200); n++) {
        const { props } = await reader.page('/g/work?page=' + n);
        assert.equal(props.paged.page, n);
        assert.equal(props.paged.total, all.length);
        assert(props.rows.length <= 200);
        assert(props.rows.every(row => row.claim !== 'other' || row.payMinor === null));
        paged.push(...props.rows);
    }
    assert.deepEqual(paged.map(r => [r.id, r.claim, r.payMinor]), all.map(r => [r.id, r.claim, r.payMinor]));
    report.pagedRowsVerified = paged.length;
    report.desktopPages = desktopPages;
    const first = (await reader.page('/g/work?deskList=1')).props;
    const own = all.filter(r => r.claim === 'mine').map(r => r.id);
    assert.deepEqual(first.rows.filter(r => r.claim === 'mine').map(r => r.id), own);
    assert(first.rows.length <= Math.max(100, own.length));
    const directory = first.deskSearch || [];
    for (const row of directory) assert.deepEqual(Object.keys(row).sort(), ['code', 'file', 'id', 'name']);
    const entries = rows => rows.map(({ id, code, file, name }) => ({ id, code, file, name })).sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(entries([...first.rows, ...directory]), entries(all));
    const expanded = [...first.rows];
    for (let n = 2; n <= first.paged.pages; n++) expanded.push(...(await reader.page('/g/work?deskList=1&page=' + n)).props.rows);
    assert.deepEqual(entries(expanded), entries(all));
    report.desktopRowsVerified = expanded.length;
    await phase('role restrictions', crew.filter(p => p.i % 8 !== 0), async (p, api) => {
        await assert.rejects(api.page('/briefs'), e => e instanceof ApiError && e.status === 403);
        await assert.rejects(api.get('/api/v1/app/now'), e => e instanceof ApiError && e.status === 403);
    });
    await phase('live status', crew, (p, api) => api.post('/api/v1/app/now', { taskId: task(p.code), code: p.code, step: 'work', active: true }));
    await phase('team visibility', crew.filter(p => p.i % 8 === 0), async (p, api) => {
        const list = (await api.get('/api/v1/app/now')).taskers;
        const group = crew.filter(other => Math.floor(other.i / 8) === Math.floor(p.i / 8));
        assert(list.length > 0 && list.every(row => group.some(o => o.id === row.accountId && o.code === row.code)));
    });
    await phase('download', crew, async (p, api) => {
        const info = await api.get(route(p.code) + '/can-download.json');
        assert.equal(info.kind, 'pack');
        const data = await api.authed(route(p.code) + '/download');
        assert.equal(data.status, 200);
        assert.equal(sha(Buffer.from(await data.arrayBuffer())), sha(pack(p)));
    });
    const senders = crew.filter(p => p.i % 8 !== 0);
    const lead = p => crew[p.i - p.i % 8];
    await phase('open chat', senders, async (p, api) => {
        p.conversation = (await api.post('/chat/api/direct', new URLSearchParams({ with: lead(p).id }))).id;
        assert(p.conversation);
    });
    const message = (p, r) => '@' + lead(p).id + ' Local trial ' + p.id + ' round ' + r;
    await phase('send messages', senders, async (p, api, r) => {
        const reply = await api.post('/chat/api/c/' + p.conversation + '/messages', { cid: 'trial-' + p.i + '-' + r, text: message(p, r), mentions: r === 0 ? [lead(p).id] : [] });
        assert(reply.message?.seq);
    }, rounds);
    await phase('read and acknowledge', senders, async p => {
        const api = clients.get(lead(p).id);
        const url = '/chat/api/c/' + p.conversation;
        const { messages } = await api.get(url + '/messages');
        assert.deepEqual(messages.map(m => m.text), Array.from({ length: rounds }, (_, r) => message(p, r)));
        await api.call('POST', url + '/read');
    });
    report.messagesVerified = senders.length * rounds;
    for (let i = 0; i < 40 && senders.some(p => !lead(p).mentions.has(p.conversation)); i++) await pause(100);
    for (const p of people) {
        const expected = senders.filter(o => p === lead(o)).map(o => o.conversation);
        assert.deepEqual([...p.mentions].sort(), expected.sort(), 'Unexpected mention delivery to ' + p.id);
    }
    report.mentionConversations = senders.length;
    await phase('review decisions', reviewers, async (p, api) => {
        const url = '/reviewer/tasks/' + task(codeForReview(p));
        const view = await api.page(url);
        await api.post(url + '/decision', { status: 'approved', note: '', submission: view.props.submission, reviewStamp: view.props.stamp });
    });
    const decided = await pool.query("SELECT shot_id FROM project_events WHERE project_id=$1 AND type='task.reviewed'", [project]);
    assert.deepEqual(decided.rows.map(r => r.shot_id).sort(), reviewers.map(p => task(codeForReview(p))).sort());
    report.approvalsVerified = decided.rowCount;
    const times = {};
    async function timed(step, fn) {
        const t = performance.now();
        const result = await fn();
        (times[step] ||= []).push(performance.now() - t);
        return result;
    }
    const slowWorkers = new Set(largeUploads ? crew.slice(0, 4) : []);
    const MiB = 1024 * 1024;
    function pacedBody(bytes) {
        let offset = 0;
        return new ReadableStream({
            async pull(controller) {
                await pause(60);
                controller.enqueue(bytes.subarray(offset, offset + 256 * 1024));
                offset += 256 * 1024;
                if (offset >= bytes.length) controller.close();
            }
        });
    }
    await phase('resume uploads', crew, async (p, api) => {
        const url = route(p.code) + '/uploads';
        const slow = slowWorkers.has(p);
        const bytes = slow ? Buffer.alloc(32 * MiB, p.i + 1) : pack(p);
        const piece = slow ? 8 * MiB : 65536;
        const form = new URLSearchParams({ packName: p.code + '.zip', packSize: String(bytes.length), packHead: sha(bytes.subarray(0, MiB)), packModified: '1' });
        const first = await timed('open', () => api.post(url, form));
        assert(first.id && first.received === 0);
        const put = async (offset, body) => {
            const res = await api.authed(url + '/' + first.id + '/pack?offset=' + offset, {
                method: 'PUT', body: slow ? () => pacedBody(body) : body, headers: { 'content-type': 'application/octet-stream', 'X-Piece-SHA256': sha(body) }
            });
            assert.equal(res.status, 200);
            assert.equal((await res.json()).received, offset + body.length);
        };
        await timed('firstPiece', () => put(0, bytes.subarray(0, piece)));
        if (slow) await pause(1500);
        const resume = await timed('resume', () => api.post(url, form));
        assert.equal(resume.id, first.id);
        assert.equal(resume.received, piece);
        await timed('secondPiece', () => put(piece, bytes.subarray(piece, slow ? 2 * piece : bytes.length)));
        if (slow) {
            for (let offset = 2 * piece; offset < bytes.length; offset += piece) {
                await put(offset, bytes.subarray(offset, offset + piece));
            }
        }
        assert.match(first.id, /^[a-f0-9]{24}$/);
        const file = path.join(folder, 'data', 'tmp', 'uploads', first.id, 'pack');
        assert.equal(sha(await fs.promises.readFile(file)), sha(bytes));
    });
    await verifyClaims();
    report.uploadsVerified = crew.length;
    report.largeUploadsVerified = slowWorkers.size;
    const p95 = samples => percentile(samples.sort((a,b) => a-b), .95);
    report.uploadP95ms = Object.fromEntries(Object.entries(times).map(([key, samples]) =>
        [key, p95(samples)]));
    console.log('upload p95', JSON.stringify(report.uploadP95ms));
    for (let i = 0; i < 40 && crew.some(p => !p.uploadHints); i++) await pause(100);
    assert(crew.every(p => p.uploadHints > 0), 'All workers should receive a live upload update');
    report.uploadHints = { recipients: crew.length, maxPerWorker: Math.max(...crew.map(p => p.uploadHints)) };
    if (seconds) await sustained();
    report.liveAtEnd = sockets.filter(s => s.readyState === WebSocket.OPEN).length;
    assert.equal(report.liveAtEnd, count);
    assert(!report.socketErrors);
    await phase('refresh sessions', people, async (p, api) => {
        assert(await timed('refresh', () => api.refresh()));
        await timed('identity', () => identity(p, api));
    });
    report.sessionP95ms = { refresh: p95(times.refresh), identity: p95(times.identity) };
    console.log('session p95', JSON.stringify(report.sessionP95ms));
    await phase('live workbench', crew, async (p, api) => {
        const live = await api.get('/g/work/live.json');
        const id = task(p.code);
        assert.equal(live.claims[id]?.state, 'mine');
        const own = live.uploads.filter(u => u.mine);
        assert.equal(own.length, 1);
        assert.equal(own[0].taskId, id);
        assert.equal(own[0].received, own[0].size);
        assert(live.uploads.every(u => u.mine || (u.ok === undefined && !u.text)));
    });
    await phase('sign out', people, async (p, api) => { await api.logout(); assert(!api.signedIn()); });
    const remaining = await pool.query('SELECT count(*)::int AS n FROM sessions WHERE account_id = ANY($1)', [people.map(p => p.id)]);
    report.remainingSessions = remaining.rows[0].n;
    assert.equal(report.remainingSessions, 0, 'The site must invalidate every sign-in');
}

async function sustained() {
    const started = performance.now(), before = report.requests, samples = [];
    const peak = { rssMiB: 0, dbConnections: 0, dbWaiting: 0 };
    const elapsed = () => performance.now() - started;
    const observe = async () => {
        while (elapsed() < seconds * 1000) {
            await sampleServer(peak);
            await pause(1000);
        }
    };
    const loops = people.map(async p => {
        const api = clients.get(p.id);
        await pause((p.i * 137) % 2000);
        for (let step = p.i; elapsed() < seconds * 1000; step++) {
            const at = performance.now();
            try {
                if (step % 5 === 0) assert.equal((await api.me()).id, p.id);
                else if (step % 5 === 1) assert(Array.isArray((await api.get('/chat/api/conversations')).conversations));
                else if (p.i < workers && step % 5 === 2) await api.post('/api/v1/app/now', { taskId: task(p.code), code: p.code, step: 'work', active: true });
                else {
                    const url = p.role === 'review' ? '/reviewer' : p.role === 'dispatch' ? '/dispatch' : '/g/work';
                    assert((await api.page(workUrl(url))).props);
                }
            } catch (err) {
                if (report.errors.length < 25) report.errors.push({ phase: 'sustained', user: p.id, status: err.status, code: err.code });
            }
            samples.push(performance.now() - at);
            await pause(1200 + ((step * 311 + p.i * 37) % 1600));
        }
    });
    const done = await Promise.allSettled([observe(), ...loops]);
    for (const result of done) if (result.status === 'rejected') throw result.reason;
    samples.sort((a,b) => a-b);
    report.sustained = { seconds, requests: report.requests - before, p50ms: percentile(samples, .5),
        p95ms: percentile(samples, .95), maxMs: percentile(samples, 1), peak };
    console.log('sustained', JSON.stringify(report.sustained));
    assert(!report.errors.length);
}

async function main() {
    const made = await createDatabase({ migrated: true });
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-users-'));
    const pool = db.openPool(made.url, { max: 2 });
    let site;
    try {
        await seed(pool, folder);
        site = await startSite({
            MODEL3D_ENV_FILE: '', MODEL3D_DATABASE_URL: made.url, HOST: '127.0.0.1', DATA_DIR: path.join(folder, 'data'),
            MODEL3D_SECRETS: path.join(folder, 'secrets.json'), MODEL3D_CONFIG: path.join(folder, 'config.json'),
            MODEL3D_WATCH: '0', NODE_ENV: 'development',
            ...(profile ? { NODE_OPTIONS: '--require "' + path.join(__dirname, 'site-profile.js').replaceAll('\\', '/') + '"' } : {})
        }, { ms: 60000 });
        base = site.base;
        assert.equal(new URL(base).hostname, '127.0.0.1');
        await exercise(pool, folder);
        if (profile) {
            const snapshot = await fetch(base + '/metrics', { headers: { 'x-trial-snapshot': '1' }, redirect: 'error' });
            assert.equal(snapshot.status, 200);
            await snapshot.text();
            assert(fs.existsSync(path.join(results, 'profile.json')));
        }
        report.passed = true;
    } finally {
        for (const ws of sockets) ws.terminate();
        if (site) await site.stop();
        await pool.end();
        await made.drop();
        fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
    }
}
main().catch(e => {
    report.passed = false;
    console.error(e.message.slice(0, 180), e.stack?.split('\n').find(l => l.includes('site-users.js:')), report.errors.slice(0, 2));
    process.exitCode = 1;
}).finally(() => fs.writeFileSync(path.join(results, 'report.json'), JSON.stringify(report, null, 2)));

