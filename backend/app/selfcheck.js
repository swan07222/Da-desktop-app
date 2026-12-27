// @ts-check
'use strict';

// `Ybtianke.exe --self-check`: the packaged program started once before it is published (scripts/self-check.js, used by
// scripts/release.ps1 and CI). It starts as always, from its own asar, but in folders of its own, beside an app that may be
// running: no tray icon, no start menu entry, no network, no Studio folder, no second-instance call, nothing shown. It waits for
// the sign-in screen and answers with its exit code: 0 good, 1 not (what was wrong goes to stderr).

const fs = require('fs');
const os = require('os');
const path = require('path');

const FLAG = '--self-check';
/** The check's own folder, <temp>/<PREFIX><process id>: scripts/self-check.js removes it when the program has ended */
const PREFIX = 'ybtianke-self-check-';
/** (the first start of a new program is slow: Windows looks through every file of it) */
const MOST_MS = 120_000;
/** Asked of the page until it answers: the sign-in screen is there, its words are, and the main process answers it */
const LOOK = `(async () => {
    if (!document.querySelector('.dk-signin input[name=password]')) return null;
    const info = await window.m3d.invoke('app.info');
    return { version: info.version, words: document.body.innerText.trim().length };
})()`;

/** app: Electron's, not ready yet → null for a normal start, else { end(problem), watch(win) } */
function selfCheck(app, argv = process.argv) {
    if (!argv.includes(FLAG)) return null;
    const dir = path.join(os.tmpdir(), `${PREFIX}${process.pid}`);
    fs.rmSync(dir, { recursive: true, force: true });
    for (const [name, folder] of /** @type {Array<['userData' | 'sessionData' | 'documents' | 'downloads', string]>} */ ([['userData', 'profile'], ['sessionData', 'profile'], ['documents', 'documents'], ['downloads', 'downloads']])) {
        fs.mkdirSync(path.join(dir, folder), { recursive: true });
        app.setPath(name, path.join(dir, folder));
    }
    let over = false;
    /** problem: '' when all is well */
    function end(problem) {
        if (over) return;
        over = true;
        if (problem) process.stderr.write(`self-check: ${problem}\n`);
        else process.stdout.write(`${JSON.stringify({ ok: true, version: app.getVersion() })}\n`);
        app.exit(problem ? 1 : 0);
    }
    const thrown = (err) => end(String(err && err.stack || err));
    process.on('uncaughtException', thrown);
    process.on('unhandledRejection', thrown);
    setTimeout(() => end(`no sign-in screen after ${MOST_MS / 1000} s`), MOST_MS);

    /** The app's window, just made */
    function watch(win) {
        const wc = win.webContents;
        wc.on('preload-error', (_e, file, err) => end(`preload ${path.basename(String(file))}: ${err && err.message}`));
        wc.on('did-fail-load', (_e, code, text, url) => end(`${url} did not load: ${text} (${code})`));
        wc.on('render-process-gone', (_e, d) => end(`the window ended: ${d && d.reason}`));
        wc.on('did-finish-load', async () => {
            while (!over) {
                const seen = await wc.executeJavaScript(LOOK).catch((err) => ({ problem: String(err && err.message || err) }));
                if (seen && seen.problem) return end(seen.problem);
                if (seen && seen.version !== app.getVersion()) return end(`the window says version ${seen.version}, the program is ${app.getVersion()}`);
                if (seen && seen.words > 20) return end('');
                await new Promise((resolve) => { setTimeout(resolve, 250); });
            }
        });
    }
    return { end, watch };
}

module.exports = { selfCheck, FLAG, PREFIX };
