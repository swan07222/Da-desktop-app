// @ts-check
'use strict';

// Where Blender is. Studio has its own installer and does not carry Blender, which is installed apart: the same order as
// Studio's own bundle.py find_blender and its window.

const fs = require('fs');
const path = require('path');
const { isFile } = require('../shared/fsutil');
const { readJson } = require('./files');

/**
 * The blender.exe for the Studio app folder: the one inside it (set up by an app up to 1.1.10), the one chosen in
 * settings/blender.txt, else the usual place; of the series the tool is made for. '' when there is none
 * @param {string} app @param {NodeJS.ProcessEnv} [env]
 */
function findBlender(app, env = process.env) {
    const own = path.join(app, 'blender', 'blender.exe');
    if (isFile(own)) return own;
    const version = readJson(path.join(app, 'version.json'), {});
    const want = String((version && version.blender) || '').split('.').slice(0, 2).join('.');
    const found = [];
    try {
        const chosen = fs.readFileSync(path.join(app, 'settings', 'blender.txt'), 'utf8').replace(/^\uFEFF/, '').trim();
        if (chosen) found.push(chosen);
    } catch (_) { /* none chosen */ }
    if (want) found.push(path.join(env.ProgramW6432 || env.ProgramFiles || 'C:\\Program Files', 'Blender Foundation', `Blender ${want}`, 'blender.exe'));
    return found.find((exe) => isFile(exe) && (!want || fs.existsSync(path.join(path.dirname(exe), want)))) || '';
}

module.exports = { findBlender };
