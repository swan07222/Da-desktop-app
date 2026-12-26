// @ts-check
'use strict';

// The sign-in kept between starts: the refresh token (and who signed in, for opening without network), encrypted with
// Electron's safeStorage (Windows DPAPI: only this Windows user can read it) in the app's data folder (session.bin).
// When encryption is not available, nothing is written: the sign-in lasts until the app quits.
// ready() reads it the async way (index.js waits for it at start); load() stays a quick answer from memory (a sync read only
// when it is asked before ready()). Writes are async, one at a time, and never come back after clear().

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { canSeal, seal, unseal } = require('./sealed');

/** Waits between tries to delete the kept sign-in when another program holds it */
const CLEAR_WAITS = [100, 500, 2000, 5000, 15_000];
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref(); });

function createSessionStore(dir, safeStorage) {
    const file = path.join(dir, 'session.bin');
    let memory = null;
    let none = false;      // looked, and there is no kept sign-in: not read again until one is saved
    let generation = 0;    // bumped by every save and clear: an older write in flight is dropped
    let writing = Promise.resolve();

    function write(value) {
        const mine = ++generation;
        writing = writing.then(async () => {
            if (mine !== generation || !canSeal(safeStorage)) return;
            try {
                const sealed = await seal(safeStorage, JSON.stringify(value));
                if (mine !== generation) return;
                await fsp.mkdir(dir, { recursive: true });
                const tmp = `${file}.part`;
                await fsp.writeFile(tmp, sealed);
                if (mine !== generation) { await fsp.rm(tmp, { force: true }); return; }
                await fsp.rename(tmp, file);
                // signed out while it was renamed: the file goes again (a newer save writes its own)
                if (mine !== generation && none) await fsp.rm(file, { force: true });
            } catch (_) { /* kept in memory for this run */ }
        });
        return writing;
    }

    return {
        /** Read the kept sign-in (async decrypt); one sealed with an old key is sealed again */
        async ready() {
            if (memory || none || !canSeal(safeStorage)) return memory;
            const started = generation;
            try {
                const { text, again } = await unseal(safeStorage, await fsp.readFile(file));
                if (started !== generation) return memory;      // saved or cleared meanwhile
                memory = JSON.parse(text);
                if (again) await write(memory);
            } catch (_) {
                if (started === generation) none = true;
            }
            return memory;
        },
        load() {
            if (memory) return memory;
            if (none || !canSeal(safeStorage)) return null;
            try {
                memory = JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
                return memory;
            } catch (_) {
                none = true;
                return null;
            }
        },
        save(value) {
            memory = value;
            none = false;
            write(value);
        },
        clear() {
            memory = null;
            none = true;
            generation += 1;
            try { fs.rmSync(file, { force: true }); return; } catch (_) { /* held by another program for a moment */ }
            const mine = generation;
            writing = writing.then(async () => {
                for (const ms of CLEAR_WAITS) {
                    if (mine !== generation) return; // signed in again: that save writes over it
                    try { await fsp.rm(file, { force: true }); return; } catch (_) { await sleep(ms); }
                }
            });
        },
        /** The writes asked for so far are done (tests, quitting) */
        flush: () => writing
    };
}

module.exports = { createSessionStore };
