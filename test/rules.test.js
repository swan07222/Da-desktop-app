'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { externalUrl, validId, badgeText, compareVersions } = require('../src/main/shared/rules');
const { createSettings, cleanSite } = require('../src/main/app/settings');

const SITE = 'https://platform.test';

test('links clicked in the app open in the browser only when they are web or mail addresses', () => {
    assert.equal(externalUrl('https://docs.example/a?b=1', SITE), 'https://docs.example/a?b=1');
    assert.equal(externalUrl('/notices', SITE), 'https://platform.test/notices', 'a site path becomes the site address');
    assert.equal(externalUrl('mailto:a@b.test', SITE), 'mailto:a@b.test');
    assert.equal(externalUrl('file:///C:/Windows/', SITE), '');
    assert.equal(externalUrl('javascript:alert(1)', SITE), '');
    assert.equal(externalUrl('https://u:p@evil.test/', SITE), '');
    assert.equal(externalUrl('not a url', ''), '');
});

test('ids from the window are plain', () => {
    for (const ok of ['abc', 'task_1', 'c-9.x', 'a:b']) assert.equal(validId(ok), true, ok);
    for (const bad of ['', '..', '.', 'a/b', 'a?b', 'a b', '%2e', 'x'.repeat(121), 5, null, undefined]) assert.equal(validId(bad), false, String(bad));
});

test('badge text, versions, site addresses', () => {
    assert.deepEqual([0, 1, 99, 100].map(badgeText), ['', '1', '99', '99+']);
    assert.ok(compareVersions('1.10.0', '1.9.9') > 0);
    assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
    assert.equal(cleanSite(' https://platform.test/login?x=1 '), 'https://platform.test');
    assert.equal(cleanSite('http://10.0.0.5:8080'), 'http://10.0.0.5:8080');
    assert.equal(cleanSite('ftp://platform.test'), '');
    assert.equal(cleanSite('https://user:pw@platform.test'), '');
    assert.equal(cleanSite('platform.test'), '');
});

test('settings: the person\'s address wins over the built-in one, and survives a restart', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d-desktop-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const a = createSettings(dir, { siteUrl: 'https://built.test/' });
    assert.equal(a.site(), 'https://built.test');
    a.setSite('https://mine.test/path');
    assert.equal(createSettings(dir, { siteUrl: 'https://built.test' }).site(), 'https://mine.test');
    a.set('bounds', { width: 1000, height: 700 });
    assert.deepEqual(createSettings(dir).get('bounds'), { width: 1000, height: 700 });
});
