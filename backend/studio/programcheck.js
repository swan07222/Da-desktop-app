// @ts-check
'use strict';

// Is the window of Ybtianke Studio open (its own program, with or without Blender)? It writes nothing down while it runs, so
// Windows is asked for its process. An update of this app waits for it, and it sets its own folder up by itself then.

const { execFile } = require('child_process');

const NAME = 'Ybtianke Studio.exe';

/** Is a program of this name running? null when Windows did not say (a very busy PC) @returns {Promise<boolean | null>} */
const tasklist = (name) => new Promise((resolve) => {
    execFile('tasklist', ['/FI', `IMAGENAME eq ${name}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 5000 },
        (err, out) => resolve(err ? null : String(out).toLowerCase().includes(`"${name.toLowerCase()}"`)));
});

/** open(): what is known, asked again in the background when that is older than every ms; sure(): asked now */
function createProgramCheck({ name = NAME, list = tasklist, every = 10_000, clock = Date.now } = {}) {
    let open = false;
    let at = -Infinity;
    /** @type {Promise<void> | null} */
    let asking = null;
    const ask = () => {
        asking ||= list(name).then((is) => { if (is !== null) open = is; }, () => {}).then(() => { at = clock(); asking = null; });
        return asking;
    };
    return {
        open() { if (clock() - at >= every) ask(); return open; },
        async sure() { await ask(); return open; }
    };
}

module.exports = { createProgramCheck };
