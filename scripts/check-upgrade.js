'use strict';

// Offline Windows candidate check. Reconstruct the updater stream without installing over a user's app.
// node scripts/check-upgrade.js [previous output directory] [candidate output directory]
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

const previous = artifact(process.argv[2] || 'dist');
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
