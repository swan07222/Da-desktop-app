'use strict';

// Offline Windows candidate check. Reconstruct the updater stream without installing over a user's app.
// node scripts/check-upgrade.js [previous output directory | auto] [candidate output directory]
// auto: the newest older release kept under dist/, which is what people update from
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { computeOperations, OperationKind } = require('electron-updater/out/differentialDownloader/downloadPlanBuilder');
const { load } = require('js-yaml');

function artifact(dir) {
    const meta = load(fs.readFileSync(path.join(dir, 'latest.yml'), 'utf8'));
    const file = path.join(dir, path.basename(meta.path));
    const map = JSON.parse(zlib.gunzipSync(fs.readFileSync(file + '.blockmap')).toString('utf8'));
    const size = fs.statSync(file).size;
    assert.equal(size, meta.files[0].size);
    return { meta, file, size, map };
}

/** The folder with the newest release older than version: dist itself or a folder kept in it. Unusable folders are passed over */
function newestBefore(root, version) {
    const parts = (v) => v.split('.').map(Number);
    const older = (a, b) => { const x = parts(a), y = parts(b); const i = x.findIndex((n, k) => n !== y[k]); return i >= 0 && x[i] < y[i]; };
    let best = null;
    for (const dir of [root, ...fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(root, d.name))]) {
        try {
            const found = String(load(fs.readFileSync(path.join(dir, 'latest.yml'), 'utf8')).version);
            if (!/^\d+\.\d+\.\d+$/.test(found) || !older(found, version) || (best && !older(best.version, found))) continue;
            artifact(dir);
            best = { dir, version: found };
        } catch (_) { /* no complete release in this folder */ }
    }
    if (!best) throw new Error(`No release older than ${version} is kept in ${root}`);
    return best.dir;
}

function main() {
    const from = process.argv[2];
    const previous = artifact(!from || from === 'auto' ? newestBefore('dist', require('../package.json').version) : from);
    const next = artifact(process.argv[3] || 'dist/candidate');
    assert.equal(next.meta.version, require('../package.json').version);
    const plan = computeOperations(previous.map, next.map, { info() {}, warn: console.warn, error: console.error, debug: undefined });
    const oldFile = fs.openSync(previous.file, 'r');
    const newFile = fs.openSync(next.file, 'r');
    const result = crypto.createHash('sha512');
    const direct = crypto.createHash('sha512');
    const buf = Buffer.alloc(1024 * 1024);
    let total = 0, reuse = 0;
    function feed(fd, start, end, hash) {
        while (start < end) {
            const n = fs.readSync(fd, buf, 0, Math.min(buf.length, end - start), start);
            assert.ok(n, 'unexpected end of file');
            hash.update(buf.subarray(0, n));
            start += n;
        }
    }
    try {
        for (const op of plan) {
            const copy = op.kind === OperationKind.COPY;
            if (copy) reuse += op.end - op.start;
            total += op.end - op.start;
            feed(copy ? oldFile : newFile, op.start, op.end, result);
        }
        feed(newFile, 0, next.size, direct);
        assert.equal(total, next.size);
        assert.equal(direct.digest('base64'), next.meta.sha512);
        assert.equal(result.digest('base64'), next.meta.sha512);
        console.log(previous.meta.version, 'to', next.meta.version, 'verified', total, 'bytes including', reuse, 'reused bytes');
    } finally {
        fs.closeSync(oldFile);
        fs.closeSync(newFile);
    }
}

module.exports = { newestBefore };
if (require.main === module) main();
