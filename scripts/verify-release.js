'use strict';

// Verify an existing release directory with the same trust pins as the app.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { load } = require('js-yaml');
const { sha256File } = require('../backend/shared/fsutil');
const { checkDownload } = require('../backend/updates/signature');

async function verifyRelease(dir, expectedVersion) {
    const meta = load(fs.readFileSync(path.join(dir, 'latest.yml'), 'utf8'));
    assert.match(meta.version, /^\d+\.\d+\.\d+$/);
    if (expectedVersion) assert.equal(meta.version, expectedVersion);
    const name = 'Ybtianke-Setup-' + meta.version + '.exe';
    assert.equal(meta.path, name);
    assert.equal(meta.files.length, 1);
    assert.equal(meta.files[0].url, name);
    const file = path.resolve(dir, name);
    assert.equal(fs.statSync(file).size, meta.files[0].size);
    assert.ok(fs.statSync(file + '.blockmap').size);
    const hash = crypto.createHash('sha512');
    for await (const bytes of fs.createReadStream(file)) hash.update(bytes);
    assert.equal(hash.digest('base64'), meta.sha512);
    assert.equal(meta.sha512, meta.files[0].sha512);
    const release = { platform: 'windows', version: meta.version, file: name,
        sha256: await sha256File(file), signature: fs.readFileSync(file + '.sig', 'utf8').trim() };
    const check = await checkDownload(release, { file, version: meta.version });
    assert.ok(check.ok, 'Updater rejected ' + name + ' (' + check.why + ')');
    return release;
}

module.exports = { verifyRelease };
if (require.main === module) {
    verifyRelease(process.argv[2], process.argv[3]).then(r => console.log(JSON.stringify(r)))
        .catch(e => { console.error(e.message); process.exitCode = 1; });
}
