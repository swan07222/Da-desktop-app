// @ts-check
'use strict';

// Starts a downloaded or kept installer, and sees that it runs before the app closes for it

const { spawn } = require('child_process');

/** The installer as electron-updater starts it: no pages (a closed or cancelled one left the old version), the app started after it */
const UPDATE_ARGS = ['--updated', '/S', '--force-run'];
/** The kept installer of the version before, run the same way (it is not an update: the app that starts shows its window) */
const GO_BACK_ARGS = ['/S', '--force-run'];
/** An installer that is still there after this long has started: one that is blocked ends at once */
const SEEN_MS = 600;

/**
 * Start an installer and see that it runs → '' or what went wrong. The app quits only after this
 * @returns {Promise<string>}
 */
function startInstaller(file, args) {
    return new Promise((resolve) => {
        let timer = null;
        let child;
        try { child = spawn(file, args, { detached: true, stdio: 'ignore' }); } catch (err) { resolve(String(err && err.message || err)); return; }
        const ended = (code) => done(`it ended at once (${code})`);
        const done = (problem) => { clearTimeout(timer); child.off('exit', ended); resolve(problem); };
        child.once('error', (err) => done(String(err && err.message || err)));
        child.once('exit', ended);
        child.once('spawn', () => { timer = setTimeout(() => { child.unref(); done(''); }, SEEN_MS); });
    });
}

module.exports = { startInstaller, UPDATE_ARGS, GO_BACK_ARGS };
