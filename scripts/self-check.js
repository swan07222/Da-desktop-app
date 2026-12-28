// @ts-check
'use strict';

// Starts the packaged program once and waits for its own answer (backend/app/selfcheck.js):
//   node scripts/self-check.js dist/candidate/win-unpacked/Ybtianke.exe
// The smoke test runs the source; only this one shows that the package itself starts: the asar, its files, the fuses. It uses
// folders of its own, so an app that is open on this PC goes on undisturbed.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FLAG, PREFIX } = require('../backend/app/selfcheck');

/** The program gives up after two minutes; one that says nothing at all is ended a little later */
const MOST_MS = 180_000;
/** After its answer it quits, mostly within a second (on a busy PC 50 s were seen, with nothing of ours left to do): it is ended then, and its answer counts */
const QUIT_MS = 15_000;
/** Once it has ended, its last words get this long to arrive (its helpers may live a moment longer and hold the output open) */
const WORDS_MS = 2000;

/** slow: it had to be ended after its answer @returns {Promise<{ ok: boolean, version: string, why: string, slow: boolean }>} */
function selfCheck(exe, { args = [], most = MOST_MS, quit = QUIT_MS, words = WORDS_MS } = {}) {
    return new Promise((resolve) => {
        const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env;
        const child = spawn(path.resolve(exe), [...args, FLAG], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        let out = '';
        let err = '';
        let said = '';
        let late = false;
        let slow = false;
        let over = false;
        let timer = setTimeout(() => { late = true; child.kill(); }, most);
        child.stdout.on('data', (d) => {
            out += d;
            if (said) return;
            said = (/\{"ok":true,"version":"([^"]+)"\}/.exec(out) || [])[1] || '';
            if (!said) return;
            clearTimeout(timer);
            timer = setTimeout(() => { slow = true; child.kill(); done(0); }, quit);
        });
        child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
        const done = async (/** @type {number | null} */ code, problem = '') => {
            if (over) return;
            over = true;
            clearTimeout(timer);
            child.stdout.destroy();
            child.stderr.destroy();
            child.unref();
            if (child.pid) await removed(path.join(os.tmpdir(), `${PREFIX}${child.pid}`));
            const named = /self-check: ([\s\S]*)/.exec(err);
            const why = problem || (said && (slow || code === 0) ? '' : late ? `no answer within ${most / 1000} s` : named ? named[1].trim() : `it ended without an answer (exit code ${code})\n${err.trim()}`);
            resolve({ ok: !why, version: said, why, slow });
        };
        child.once('error', (e) => done(null, `it did not start: ${e.message}`));
        // a little time for the last words, not until its helpers end
        child.once('exit', (code) => { child.once('close', () => done(code)); setTimeout(() => done(code), words).unref(); });
    });
}

/** The check's own folder goes, as soon as the program's helpers let go of it; one that stays is no failure (it is in Temp) */
async function removed(dir) {
    for (let n = 0; n < 20; n++) {
        try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch (_) { await new Promise((r) => { setTimeout(r, 500); }); }
    }
    console.error(`(left behind: ${dir})`);
}

module.exports = { selfCheck };

if (require.main === module) {
    const exe = process.argv[2];
    const version = require('../package.json').version;
    selfCheck(exe || 'dist/candidate/win-unpacked/Ybtianke.exe').then((r) => {
        if (r.ok && r.version !== version) { r.ok = false; r.why = `it is version ${r.version}, package.json says ${version}`; }
        if (r.ok) console.log(`The packaged program ${r.version} starts and shows its sign-in screen${r.slow ? ' (it had to be ended: it had not quit in time)' : ''}`);
        else { console.error(`The packaged program failed its check: ${r.why}`); process.exitCode = 1; }
    });
}
