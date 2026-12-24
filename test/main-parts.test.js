'use strict';

// Main-process parts with no Electron: settings (http rule, a broken file, failed writes, the update address), the scrubbed
// log, the IPC gate and the screen-share picker.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSettings, cleanSite, updateSite } = require('../backend/app/settings');
const { placeOn } = require('../backend/app/bounds');
const { withDatabase, transaction } = require('../backend/app/database');
const { createLog } = require('../backend/app/log');
const { fromAppWindow, guarded, FORBIDDEN } = require('../backend/app/guard');
const { pickShare, shareChoices } = require('../backend/app/sharepick');
const { ApiError } = require('../backend/net/api');

const tmp = (t) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d-main-'));
    t.after(() => fs.rmSync(d, { recursive: true, force: true }));
    return d;
};

test('site address: an installed app takes https, or http only on this computer', (t) => {
    assert.equal(cleanSite('http://example.test/x', { http: false }), '');
    assert.equal(cleanSite('http://localhost:3000/a', { http: false }), 'http://localhost:3000');
    assert.equal(cleanSite('http://127.0.0.1:8080', { http: false }), 'http://127.0.0.1:8080');
    assert.equal(cleanSite('https://example.test/a', { http: false }), 'https://example.test');
    assert.equal(cleanSite('http://example.test'), 'http://example.test', 'a development run takes http');
    const s = createSettings(tmp(t), {}, { packaged: true });
    assert.equal(s.setSite('http://example.test'), '');
    assert.equal(s.clean('http://example.test'), '');
});

test('updates come from the build\'s own site only; an installed app never from an address set in the app', () => {
    assert.equal(updateSite({ siteUrl: 'https://own.test/' }, { packaged: true, fallback: 'https://other.test' }), 'https://own.test');
    assert.equal(updateSite({}, { packaged: true, fallback: 'https://other.test' }), '', 'no built-in site: no updates');
    assert.equal(updateSite({ siteUrl: 'http://own.test' }, { packaged: true }), '', 'plain http refused');
    assert.equal(updateSite({}, { packaged: false, fallback: 'http://localhost:3000' }), 'http://localhost:3000', 'a development run may use its set site');
});

test('settings: a broken settings.json is kept aside as .bad; a failed write never throws and is tried again', async (t) => {
    const dir = tmp(t);
    fs.writeFileSync(path.join(dir, 'settings.json'), '{ not json');
    const errors = [];
    const s = createSettings(dir, {}, { onError: (e) => errors.push(e) });
    assert.equal(fs.readFileSync(path.join(dir, 'settings.json.bad'), 'utf8'), '{ not json');
    assert.equal(s.get('lang', 'zh'), 'zh');
    assert.equal(errors.length, 1);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    withDatabase(dir, db => transaction(db, () => {
        assert.doesNotThrow(() => s.set('lang', 'en'));
        s.set('notify', false);
    }));
    assert.equal(s.get('lang'), 'en');
    assert.ok(errors.length >= 2);
    assert.equal(createSettings(dir).get('lang'), undefined);
    t.mock.timers.tick(5000);
    const restarted = createSettings(dir);
    assert.equal(restarted.get('lang'), 'en');
    assert.equal(restarted.get('notify'), false);
});

test('SQLite imports the old profile once, including pending downloads, transfer history and pins', t => {
    const dir = tmp(t);
    const legacy = {
        lang: 'zh', siteUrl: 'https://mine.test', pcName: '工作站',
        transferHistory: [{ id: 'job', state: 'interrupted' }],
        pendingDownloads: { job: { account: 'a1', dir: '下载' } },
        'pins:a1': ['c1'], 'quoted\'key': "a'b"
    };
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(legacy));
    const s = createSettings(dir);
    for (const [key, value] of Object.entries(legacy)) assert.deepEqual(s.get(key), value);
    s.set('lang', 'en');
    s.set('pendingDownloads', {});
    const next = createSettings(dir);
    assert.equal(next.site(), legacy.siteUrl);
    assert.equal(next.get('lang'), 'en');
    assert.deepEqual(next.get('pendingDownloads'), {});
    assert.deepEqual(next.get('transferHistory'), legacy.transferHistory);
    assert.equal(withDatabase(dir, db => db.prepare('PRAGMA integrity_check').get().integrity_check), 'ok');
});

test('SQLite rolls back an interrupted write and refuses to overwrite a newer schema', t => {
    const dir = tmp(t);
    createSettings(dir).set('lang', 'zh');
    assert.throws(() => withDatabase(dir, db => transaction(db, () => {
        db.exec('DELETE FROM settings');
        throw new Error('interrupted');
    })), /interrupted/);
    assert.equal(createSettings(dir).get('lang'), 'zh');
    withDatabase(dir, db => db.exec('PRAGMA user_version = 99'));
    assert.throws(() => createSettings(dir), /Unsupported desktop database version/);
});

test('a broken profile database is put aside with the kept sign-in, and one unreadable value does not stop the app', t => {
    const dir = tmp(t);
    const errors = [];
    const onError = (e) => errors.push(e);
    createSettings(dir).set('siteUrl', 'https://mine.test');
    withDatabase(dir, db => db.exec("INSERT INTO settings (key, value) VALUES ('notify', '{broken')"));
    const s = createSettings(dir, {}, { onError });
    assert.equal(s.site(), 'https://mine.test');
    assert.equal(s.get('notify', true), true);
    assert.equal(errors.length, 1);

    // the site's address is lost: the token kept for it must not go to the built-in one
    const token = path.join(dir, 'session.bin');
    for (const spoil of [
        () => withDatabase(dir, db => db.exec("UPDATE settings SET value = '{broken' WHERE key = 'siteUrl'")),
        () => fs.writeFileSync(path.join(dir, 'desktop.sqlite'), Buffer.alloc(8192, 7))
    ]) {
        fs.writeFileSync(token, 'sealed');
        spoil();
        const fresh = createSettings(dir, { siteUrl: 'https://built.test' }, { onError });
        assert.equal(fresh.site(), 'https://built.test');
        assert.equal(fs.existsSync(token), false);
        assert.ok(fs.existsSync(path.join(dir, 'desktop.sqlite.bad')));
        fresh.set('siteUrl', 'https://mine.test');
        assert.equal(createSettings(dir).site(), 'https://mine.test');
    }
});

test('the window opens where it was, but never off every screen or at a size that is not one', () => {
    const areas = [{ x: 0, y: 0, width: 1920, height: 1032 }, { x: -1280, y: 100, width: 1280, height: 984 }];
    const at = { x: -1200, y: 120, width: 1000, height: 700 };
    assert.deepEqual(placeOn(at, areas), at);
    assert.deepEqual(placeOn({ x: -8, y: -8, width: 1936, height: 1048 }, areas), { x: -8, y: -8, width: 1936, height: 1048 });
    // the second monitor is gone
    assert.deepEqual(placeOn(at, areas.slice(0, 1)), { width: 1000, height: 700 });
    assert.deepEqual(placeOn({ x: 1900, y: 10, width: 1000, height: 700 }, areas), { width: 1000, height: 700 });
    for (const bad of [null, 'text', {}, { x: 'a', width: 'wide' }, { width: 1e30, height: 5 }, []]) assert.deepEqual(placeOn(bad, areas), { width: 1280, height: 820 });
});

test('main log: scrubbed (home folder, addresses, tokens), kept to its size', (t) => {
    const dir = tmp(t);
    const file = path.join(dir, 'logs', 'main.log');
    const log = createLog(file, { home: 'C:\\Users\\Li', most: 300 });
    const err = new Error('failed https://site.test/a?token=abcdefgh12345 for li@mail.test'); // gitleaks:allow synthetic token for redaction
    err.stack = `${err.message}\n    at C:\\Users\\Li\\AppData\\x.js:1`;
    assert.equal(log.write('update', err), true);
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /Users\\Li|site\.test|li@mail|abcdefgh12345/);
    assert.match(text, /update failed <address>/);
    for (let i = 0; i < 10; i++) log.write('uncaught', 'x'.repeat(50));
    assert.ok(fs.existsSync(`${file}.old`), 'the full log moved aside');
    assert.ok(fs.statSync(file).size < 400);
});

test('IPC gate: only the app window\'s own page; errors answered in one shape', async () => {
    const wc = {};
    const win = { webContents: wc, isDestroyed: () => false };
    const top = { url: 'app://m3d/index.html', parent: null };
    assert.equal(fromAppWindow({ sender: wc, senderFrame: top }, win), true);
    assert.equal(fromAppWindow({ sender: {}, senderFrame: top }, win), false, 'another web contents');
    assert.equal(fromAppWindow({ sender: wc, senderFrame: { url: 'https://evil.test/' } }, win), false, 'another page');
    assert.equal(fromAppWindow({ sender: wc, senderFrame: { url: 'app://m3d/x', parent: top } }, win), false, 'a frame inside');
    assert.equal(fromAppWindow({ sender: wc, senderFrame: top }, { ...win, isDestroyed: () => true }), false);
    assert.equal(fromAppWindow({ sender: wc, senderFrame: top }, null), false);
    const seen = [];
    const h = guarded('x.y', async (a) => { if (a === 'net') throw new ApiError(0, 'network'); if (a === 'bug') throw new Error('boom'); return a === 'none' ? undefined : a; }, () => win, (n, e, answer) => seen.push([n, answer.error.status, answer.error.code]));
    const e = { sender: wc, senderFrame: top };
    assert.deepEqual(await h(e, 5), { ok: true, value: 5 });
    assert.deepEqual(await h(e, 'none'), { ok: true, value: null });
    assert.deepEqual(await h({ sender: {}, senderFrame: top }, 5), FORBIDDEN);
    const net = await h(e, 'net');
    assert.equal(net.ok, false);
    assert.equal(net.error.code, 'network');
    const bug = await h(e, 'bug');
    assert.equal(bug.error.status, 500);
    assert.equal(bug.error.message, 'boom');
    assert.deepEqual(seen, [['x.y', 0, 'network'], ['x.y', 500, 'error']]);
});

test('screen share: the person picks a screen or a window; Cancel shares nothing', async () => {
    const sources = [{ id: 'window:1', name: 'Blender' }, { id: 'screen:0', name: 'Screen 1' }, { id: 'window:2', name: '' }, { id: 'window:3', name: 'Ybtianke' }, { id: 'screen:1', name: 'Screen 2' }];
    assert.deepEqual(shareChoices(sources).map((s) => s.id), ['screen:0', 'screen:1', 'window:1']);
    let asked = null;
    const electron = (response) => ({
        desktopCapturer: { getSources: async () => sources },
        dialog: { showMessageBox: async (_w, o) => { asked = o; return { response }; } }
    });
    assert.equal((await pickShare(electron(2), {}, 'en')).id, 'window:1');
    assert.deepEqual(asked.buttons, ['Screen 1', 'Screen 2', 'Blender', 'Cancel']);
    assert.equal(await pickShare(electron(3), {}, 'zh'), null);
    assert.equal(asked.buttons[3], '取消');
    assert.equal(await pickShare({ desktopCapturer: { getSources: async () => [] }, dialog: {} }, {}), null);
});

test('opening a file, a folder or a link: a failure Windows reports becomes words, never a silent nothing', async () => {
    const { opened } = require('../backend/shared/helpers');
    assert.equal(await opened(async () => '', 'C:/x'), true, 'openPath answers \'\' when it opened');
    await assert.rejects(opened(async () => 'Failed to open path', 'C:/x'), (e) => e.code === 'open-failed' && /Failed to open path/.test(e.en) && /Windows 没能打开它/.test(e.zh));
    await assert.rejects(opened(async () => { throw new Error('no browser'); }, 'https://x.test'), (e) => /no browser/.test(e.en));
});

test('Studio screenshot: Studio\'s own window by its handle, else Blender\'s exact title; never a browser tab about Blender', () => {
    const { studioWindow, windowOf } = require('../backend/chat/studioshot');
    const pic = (empty = false) => ({ isEmpty: () => empty });
    const tab = { id: 'window:111:0', name: 'Blender Manual - Google Chrome', thumbnail: pic() };
    const docs = { id: 'window:112:0', name: 'blender.org - Home of the Blender project', thumbnail: pic() };
    const studio = { id: 'window:222:0', name: 'C:\\Users\\x\\Documents\\Model3D Studio\\jobs\\p1_t001-1\\work\\p1_t001-1.blend - Blender 5.3', thumbnail: pic() };
    assert.equal(studioWindow([tab, docs, studio], '222'), studio, 'by the handle of Blender\'s process');
    assert.equal(studioWindow([tab, docs, studio], ''), studio, 'by Blender\'s own title');
    assert.equal(studioWindow([tab, docs]), null);
    assert.equal(studioWindow([tab, { ...studio, name: 'Blender' }]).name, 'Blender');
    assert.equal(studioWindow([studio, { ...studio, id: 'window:333:0' }]), null, 'two Blenders: not guessed');
    assert.equal(studioWindow([{ ...studio, thumbnail: pic(true) }], '222'), null, 'minimised');
    return windowOf(0).then((h) => assert.equal(h, ''));
});
