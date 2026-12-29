'use strict';

// A downloaded ZIP becomes a shot in Studio: unpacked by Studio's own rules, never while Studio has the shot open.
// tostudio.js downloads it and says how it went

const path = require('path');
const { stageReplacement } = require('../studio/repairs');
const { ApiError } = require('../net/api');
const { Stopped } = require('../transfers/files');
const { NAME_RE, zipStem } = require('../shared/shots');
const { byCode } = require('../shared/hints');

const STUDIO_LOOK_MS = 2000;
const wait = (ms, signal) => new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); if (signal) signal.removeEventListener('abort', done); resolve(undefined); }
    if (signal) signal.addEventListener('abort', done, { once: true });
});

/**
 * The one shot a ZIP brought: the one its name says, else what Studio says this very ZIP made (a helper of an older Studio
 * does not say), else the only shot that is new; '' when none can be told apart. before: the shots there before the unpack
 */
function unpackedShot(file, before, unpacked, shots) {
    const stem = zipStem(file);
    if (NAME_RE.test(stem) && shots.some((x) => x.package === stem)) return stem;
    const made = unpacked && unpacked.unpacked && Array.isArray(unpacked.unpacked[path.basename(file)])
        ? unpacked.unpacked[path.basename(file)].filter((p) => typeof p === 'string' && shots.some((x) => x.package === p)) : null;
    if (made) return made.length === 1 ? made[0] : '';
    const fresh = shots.filter((x) => !before.has(x.package) && !x.site);
    return fresh.length === 1 ? fresh[0].package : '';
}

function createPlacing({ studio, studioRoot, send }) {
    /**
     * The repair takes the old copy's place, once Studio is closed: until then the old copy stays where Studio may have it
     * open. Moved and unpacked in one go, so the shot is never missing for longer than that. staged(backup): the old copy is
     * aside now, for the caller to put back when something goes wrong
     */
    async function replaceShot(pkg, file, name, staged, waiting, signal) {
        for (;;) {
            if (studio.running()) waiting();
            while (studio.running()) {
                if (signal.aborted) throw new Stopped();
                await wait(STUDIO_LOOK_MS, signal);
            }
            const out = await studio.exclusive(async () => {
                if (signal.aborted) throw new Stopped();
                if (studio.running()) return null;
                if (!studio.state().python) throw new ApiError(409, 'no-studio');
                const before = new Set(studio.list().shots.map((x) => x.package));
                const backup = stageReplacement(studioRoot, pkg, file, name);
                staged(backup);
                send('studio', { changed: true });
                const unpacked = await studio.unpackNow();
                // Studio was opened just now and unpacks the ZIP itself, in its own time
                return { file: backup.target, before, unpacked, late: unpacked.code === 'studio-open' };
            });
            if (out && out.late) return intoStudio(out.file, pkg, signal, waiting);
            if (out) return out;
        }
    }

    /**
     * The downloaded ZIP unpacked by Studio's own rules, one unpack at a time, with the shots there just before it (a shot
     * another download brings is not taken for this one). While Studio is open it unpacks jobs/ itself (the app never races
     * it): the ZIP waits there until its shot appears, or Studio is closed and the app unpacks it
     */
    async function intoStudio(file, pkgName, signal, waiting = () => {}) {
        const before = new Set(studio.list().shots.map((x) => x.package));
        const stem = zipStem(file);
        const wants = [pkgName, NAME_RE.test(stem) ? stem : ''].filter(Boolean);
        if (studio.running()) waiting();
        while (studio.running()) {
            if (signal && signal.aborted) throw new Stopped();
            const now = studio.list();
            const fresh = now.shots.filter((x) => !before.has(x.package) && !x.site);
            if (wants.some((p) => now.shots.some((x) => x.package === p)) || (!wants.length && fresh.length === 1)
                || (!now.zips.includes(path.basename(file)) && fresh.length > 0)) {
                return { file, before, unpacked: { ok: true, errors: [] } };
            }
            await wait(STUDIO_LOOK_MS, signal);
        }
        return studio.exclusive(async () => {
            const unpacked = studio.state().python ? await studio.unpackNow() : { ok: false, ...byCode('no-studio') };
            return { file, before, unpacked };
        });
    }

    return { replaceShot, intoStudio };
}

module.exports = { createPlacing, unpackedShot };
