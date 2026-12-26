'use strict';

// The release check compares with the version people have now (scripts/check-upgrade.js), and the main button of a claim keeps
// its own colours (frontend/css/org.css): dark text on the dark theme's surface could not be read.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { newestBefore } = require('../scripts/check-upgrade');

function release(dir, version, { whole = true } = {}) {
    fs.mkdirSync(dir, { recursive: true });
    const name = `Ybtianke-Setup-${version}.exe`;
    fs.writeFileSync(path.join(dir, 'latest.yml'), `version: ${version}\nfiles:\n  - url: ${name}\n    size: 3\npath: ${name}\n`);
    if (!whole) return;
    fs.writeFileSync(path.join(dir, name), 'exe');
    fs.writeFileSync(path.join(dir, `${name}.blockmap`), zlib.gzipSync('{}'));
}

test('the upgrade check takes the newest whole release older than this one, wherever dist keeps it', (t) => {
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'yb-dist-'));
    t.after(() => fs.rmSync(dist, { recursive: true, force: true }));
    release(dist, '1.1.6');
    release(path.join(dist, 'release-1.1.9'), '1.1.9');
    release(path.join(dist, 'published'), '1.1.10');
    release(path.join(dist, 'candidate'), '1.1.12');
    release(path.join(dist, 'broken'), '1.1.11', { whole: false });
    assert.equal(newestBefore(dist, '1.1.12'), path.join(dist, 'published'));
    assert.equal(newestBefore(dist, '1.1.10'), path.join(dist, 'release-1.1.9'));
    assert.throws(() => newestBefore(dist, '1.1.6'), /No release older/);
});

test('Take keeps the main button\'s colours: a claim\'s plain buttons only get the surface colour', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'css', 'org.css'), 'utf8');
    const rules = [...css.matchAll(/([^{}]*\.wk-claim button[^{}]*)\{([^}]*)\}/g)].filter((m) => /background/.test(m[2]));
    assert.ok(rules.length);
    for (const m of rules) assert.match(m[1], /:not\(\.btn-primary\)/);
});
