'use strict';

// Blender and FFmpeg stored once: linked to the installer's copy, copied where links cannot be made, and an older full copy
// relinked; deleting either name leaves the other whole
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { linkOrCopy, copyBeside, relink } = require('../src/main/studio/install');

function tree() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d-links-'));
    const src = path.join(dir, 'resources', 'blender');
    fs.mkdirSync(path.join(src, '5.3', 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(src, 'blender.exe'), 'exe');
    fs.writeFileSync(path.join(src, '5.3', 'scripts', 'a.py'), 'print(1)');
    return { dir, src };
}

test('Blender is linked, not copied, and deleting the installer\'s copy leaves Studio\'s whole', async () => {
    const { dir, src } = tree();
    const app = path.join(dir, 'app');
    fs.mkdirSync(app);
    await copyBeside(src, path.join(app, 'blender'), () => true);
    const exe = path.join(app, 'blender', 'blender.exe');
    assert.equal(fs.statSync(exe).nlink, 2);
    assert.equal(fs.readFileSync(path.join(app, 'blender', '5.3', 'scripts', 'a.py'), 'utf8'), 'print(1)');
    fs.rmSync(path.join(dir, 'resources'), { recursive: true, force: true });   // an app update removes the old resources
    assert.equal(fs.readFileSync(exe, 'utf8'), 'exe');
    assert.equal(fs.statSync(exe).nlink, 1);
});

test('where links cannot be made the folder is copied', async () => {
    const { dir, src } = tree();
    const to = path.join(dir, 'copy');
    const how = await linkOrCopy(src, to, () => true, async () => { throw Object.assign(new Error('cross-device'), { code: 'EXDEV' }); });
    assert.equal(how, 'copied');
    assert.equal(fs.statSync(path.join(to, 'blender.exe')).nlink, 1);
    assert.equal(fs.readFileSync(path.join(to, '5.3', 'scripts', 'a.py'), 'utf8'), 'print(1)');
});

test('an older full copy is relinked file by file; a file that differs is left alone', async () => {
    const { dir, src } = tree();
    const app = path.join(dir, 'app');
    await fsp.cp(path.join(dir, 'resources'), app, { recursive: true, preserveTimestamps: true });
    fs.writeFileSync(path.join(app, 'blender', '5.3', 'scripts', 'a.py'), 'changed!');
    const r = await relink(path.join(dir, 'resources'), app);
    assert.equal(r.linked, 1);
    assert.equal(fs.statSync(path.join(app, 'blender', 'blender.exe')).nlink, 2);
    assert.equal(fs.readFileSync(path.join(app, 'blender', '5.3', 'scripts', 'a.py'), 'utf8'), 'changed!');
    assert.equal((await relink(path.join(dir, 'resources'), app)).linked, 0, 'once');
    assert.equal(fs.existsSync(src), true);
});
