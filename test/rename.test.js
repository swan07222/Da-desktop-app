'use strict';

// Model3D → Ybtianke (1.1.5): the data folder and the Studio folder move to the new names once, and nothing is lost or split
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { moveOldData, studioFolder } = require('../src/main/app/rename');
const { keepInstaller, previousInstaller } = require('../src/main/updates/installers');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'm3d-rename-'));

test('the data folder moves whole when the new one is not there', () => {
    const appData = tmp();
    fs.mkdirSync(path.join(appData, 'Model3D', 'installers'), { recursive: true });
    fs.writeFileSync(path.join(appData, 'Model3D', 'settings.json'), '{"siteUrl":"https://site.test"}');
    const userData = path.join(appData, 'Ybtianke');
    assert.equal(moveOldData(appData, userData), 'moved');
    assert.equal(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8'), '{"siteUrl":"https://site.test"}');
    assert.equal(fs.existsSync(path.join(appData, 'Model3D')), false);
    assert.equal(moveOldData(appData, userData), 'none', 'once');
});

test('a new folder Electron already made: the old entries it lacks move in', () => {
    const appData = tmp();
    fs.mkdirSync(path.join(appData, 'Model3D'));
    fs.writeFileSync(path.join(appData, 'Model3D', 'settings.json'), '{}');
    fs.writeFileSync(path.join(appData, 'Model3D', 'Local State'), 'keys');
    fs.mkdirSync(path.join(appData, 'Ybtianke', 'Crashpad'), { recursive: true });
    assert.equal(moveOldData(appData, path.join(appData, 'Ybtianke')), 'moved');
    assert.deepEqual(fs.readdirSync(path.join(appData, 'Ybtianke')).sort(), ['Crashpad', 'Local State', 'settings.json']);
    assert.equal(fs.existsSync(path.join(appData, 'Model3D')), false);
});

test('no old folder: nothing happens', () => {
    const appData = tmp();
    assert.equal(moveOldData(appData, path.join(appData, 'Ybtianke')), 'none');
});

test('the Studio folder moves to Ybtianke Studio; a development run renames nothing', () => {
    const docs = tmp();
    fs.mkdirSync(path.join(docs, 'Model3D Studio', 'jobs', 'shot_t001-1'), { recursive: true });
    assert.equal(studioFolder(docs, { move: false }), path.join(docs, 'Model3D Studio'));
    assert.equal(fs.existsSync(path.join(docs, 'Model3D Studio')), true);
    assert.equal(studioFolder(docs), path.join(docs, 'Ybtianke Studio'));
    assert.equal(fs.existsSync(path.join(docs, 'Ybtianke Studio', 'jobs', 'shot_t001-1')), true);
    assert.equal(fs.existsSync(path.join(docs, 'Model3D Studio')), false);
    const fresh = tmp();
    assert.equal(studioFolder(fresh), path.join(fresh, 'Ybtianke Studio'), 'a fresh PC: the new name');
});

test('installers kept under the old name still count for going back', async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'Model3D-Setup-1.1.3.exe'), 'old');
    const file = path.join(tmp(), 'Ybtianke-Setup-1.1.5.exe');
    fs.writeFileSync(file, 'new');
    await keepInstaller(dir, file, '1.1.5');
    assert.ok(fs.existsSync(path.join(dir, 'Ybtianke-Setup-1.1.5.exe')));
    assert.equal(previousInstaller(dir, '1.1.5').version, '1.1.3');
});
