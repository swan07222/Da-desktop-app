'use strict';

// Ybtianke Studio has its own repository, Da-ybstudio: YBSTUDIO_DIR, else the folder next to this one.
const fs = require('fs');
const path = require('path');

const dir = path.resolve(process.env.YBSTUDIO_DIR || path.join(__dirname, '..', '..', 'Da-ybstudio'));
const present = fs.existsSync(path.join(dir, 'package.json'));
/** The app folder of the Studio build of the version that repository is at; '' when the repository is not there */
const built = () => (present ? path.join(dir, 'dist', require(path.join(dir, 'package.json')).version, 'Ybtianke-Offline-Studio', 'app') : '');

module.exports = { dir, present, built };
