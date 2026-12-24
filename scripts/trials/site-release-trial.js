'use strict';

// Stage real installers only in a disposable website instance. Never takes a remote target.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const os = require('node:os');
const { createRequire } = require('node:module');
const { pipeline } = require('node:stream/promises');
const { verifyRelease } = require('../verify-release');
const { checkDownload } = require('../../backend/updates/signature');
const admin = new URL(process.env.MODEL3D_TEST_DATABASE_URL || '');
assert(admin.hostname === '127.0.0.1' && admin.username === 'trial' && admin.port && admin.pathname === '/postgres');
assert(process.env.NODE_ENV === 'test' && process.env.TRIAL_RESULTS);
const website = createRequire(path.join(process.env.TRIAL_SITE || '', 'package.json'));
const { createDatabase } = website('./backend/tests/helpers/database');
const { startSite } = website('./backend/tests/helpers/site');
const db = website('./backend/src/core/db');
const { insertAll } = website('./backend/src/core/db/document');
const { release, pull, setPercent } = website('./backend/scripts/app-release');
const { bucketOf } = website('./backend/src/modules/apps/releases');
const output = path.resolve(__dirname, '../../dist');
const candidate = path.join(output, 'candidate');

async function test() {
    const old = await verifyRelease(output);
    const next = await verifyRelease(candidate, require('../../package.json').version);
    const made = await createDatabase({ migrated: true });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yb-release-'));
    const dataDir = path.join(dir, 'data');
    const platform = 'windows';
    let site;
    try {
        const pool = db.openPool(made.url, { max: 2 });
        try {
            await insertAll(pool, 'accounts', { accounts: [{ id: 'trial', name: 'Release trial', status: 'active',
                email: 'release@x.test', roles: ['admin'], createdAt: new Date().toISOString() }], teams: [] });
        } finally { await pool.end(); }
        const config = path.join(dir, 'config.json'), secrets = path.join(dir, 'secrets.json');
        fs.writeFileSync(config, JSON.stringify({ orgs: [{ id: 'g', name: 'Trial', workerIds: ['g'] }],
            adminEmails: ['release@x.test'], superAdmins: ['release@x.test'], siteUrl: '' }));
        fs.writeFileSync(secrets, JSON.stringify({ sessionSecret: crypto.randomBytes(32).toString('hex'), workers: [] }));
        site = await startSite({ MODEL3D_ENV_FILE: '', MODEL3D_DATABASE_URL: made.url,
            HOST: '127.0.0.1', SITE_URL: 'http://127.0.0.1', MODEL3D_KEY_COPIES: path.join(dir, 'keys'),
            MODEL3D_BACKUP_RECIPIENT: '', MODEL3D_ACCEL_PREFIX: '', NODE_ENV: 'production', MODEL3D_ROLE: 'web', DATA_DIR: dataDir,
            MODEL3D_SECRETS: secrets, MODEL3D_CONFIG: config, MODEL3D_WATCH: '0' }, { ms: 60000 });
        assert.equal(new URL(site.base).hostname, '127.0.0.1');
        const get = async (url, headers = {}, status = 200) => {
            const response = await fetch(site.base + url, { redirect: 'error', headers, signal: AbortSignal.timeout(90000) });
            assert.equal(response.status, status, url);
            return response;
        };
        const publish = (from, r, percent) => {
            const file = path.join(from, r.file);
            release({ dataDir, platform, file, version: r.version, percent: String(percent),
                sig: file + '.sig', also: [file + '.blockmap', path.join(from, 'latest.yml')] });
        };
        const ask = async (version, device) => (await get('/api/v1/app/release?platform=windows&version=' + version + '&device=' + device)).json();
        const verifyOffer = async (response, r, from) => {
            assert.equal(response.update, 'offer');
            const base = '/app/download/windows/';
            assert.equal(response.latest.url, base + r.file);
            assert.equal(response.latest.version, r.version);
            assert.equal(response.latest.sha256, r.sha256);
            for (const name of ['latest.yml', r.file + '.blockmap']) {
                assert.deepEqual(Buffer.from(await (await get(base + name)).arrayBuffer()), fs.readFileSync(path.join(from, name)));
            }
            const range = await get(response.latest.url, { Range: 'bytes=0-1023' }, 206);
            assert.equal((await range.arrayBuffer()).byteLength, 1024);
            const file = path.join(dir, r.file);
            await pipeline(/** @type {ReadableStream} */ ((await get(response.latest.url)).body), fs.createWriteStream(file, { flags: 'wx' }));
            assert.deepEqual(await checkDownload({ ...response.latest, platform }, { file, version: r.version }), { ok: true });
            console.log('PASS feed, metadata, byte range and signed download', r.version);
        };
        publish(output, old, 100);
        publish(candidate, next, 10);
        const ids = Array.from({ length: 1000 }, (_, i) => i.toString(16).padStart(32, '0'));
        const trial = ids.find(id => bucketOf(id, next.version) < 10);
        const held = ids.find(id => bucketOf(id, next.version) >= 10);
        assert.equal((await ask(old.version, held)).update, 'none');
        await verifyOffer(await ask(old.version, trial), next, candidate);
        setPercent({ dataDir, platform, percent: '100' });
        assert.equal((await ask(old.version, held)).update, 'offer');
        assert.equal((await ask(next.version, held)).update, 'none');
        console.log('PASS 10% to 100% staged rollout on loopback');
        pull({ dataDir, platform, version: next.version });
        const back = await ask(next.version, trial);
        assert.equal(back.downgrade, true);
        await verifyOffer(back, old, output);
        assert.equal((await ask(old.version, held)).update, 'none');
        console.log('PASS withdrawal and rollback on the production-mode local site');
    } finally {
        if (site) await site.stop();
        await made.drop();
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
}
test().catch(err => { console.error(err.message.slice(-1000), err.stack?.split('\n').find(l => l.includes('site-release-trial.js:'))); process.exitCode = 1; });
