'use strict';

// Studio's own Python: what changes shots (unpacking, hand-in, the upload mark) and Studio itself (update, go back) is done by
// Studio's modules, run here through studio-helper.py and studio.py

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { isFile } = require('../shared/fsutil');
const { StudioError, noStudio } = require('./errors');
const { findBlender } = require('./blender');

const HELPER = path.join(__dirname, 'studio-helper.py');
/** How long each helper command may take: a hand-in copies many GB onto a slow stick */
const HELPER_TIMEOUTS = { drives: 60e3, mark: 2 * 60e3, swap: 15 * 60e3, unpack: 60 * 60e3, import: 60 * 60e3, 'hand-in': 8 * 60 * 60e3 };

/** A tool of Studio's that ended badly (details: what it said, for the log) */
const TOOL = { zh: 'Studio 的工具出错了。请再试一次；还不行请联系组长。', en: 'A tool of Studio stopped with an error. Try again; if it still fails, ask your team leader.' };

/** A program, to its end: { code, stdout } (rejects when it cannot start, times out, or ends with a code not in okCodes) */
/** @param {string} file @param {string[]} args @param {{ cwd?: string, env?: NodeJS.ProcessEnv, timeout?: number, okCodes?: number[] }} [options] */
function runFile(file, args, { cwd = undefined, env = undefined, timeout = 60e3, okCodes = [0] } = {}) {
    return new Promise((resolve, reject) => {
        execFile(file, args, { cwd, env, timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
            const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
            if (err && !okCodes.includes(code)) {
                const e = new StudioError('python', TOOL.zh, TOOL.en, `${String(stderr || err.message).slice(-2000)}`);
                return reject(e);
            }
            resolve({ code, stdout, stderr });
        });
    });
}

/** root: Studio's folder; run: runFile, or a test's stand-in */
function createStudioPython({ root, run = runFile }) {
    const app = path.join(root, 'app');

    /** The python.exe inside the installed Blender, '' when there is none */
    const python = () => {
        const blender = findBlender(app);
        if (!blender) return '';
        const dir = path.dirname(blender);
        let found = '';
        try {
            for (const d of fs.readdirSync(dir).sort()) {
                const p = path.join(dir, d, 'python', 'bin', 'python.exe');
                if (/^\d/.test(d) && isFile(p)) { found = p; break; }
            }
        } catch (_) { found = ''; }
        return found;
    };

    /** studio-helper.py with Studio's Python: one line of JSON back */
    const helper = (command, ...args) => helperWith(command, args);
    /** addon: another add-on folder to take Studio's modules from (the installer's, for swap) */
    async function helperWith(command, args, { addon = '' } = {}) {
        const py = python();
        if (!py) throw noStudio();
        const code = fs.readFileSync(HELPER, 'utf8');
        const env = { ...pyEnv(), ...(addon ? { MODEL3D_HELPER_ADDON: addon } : {}) };
        const { stdout } = await run(py, ['-I', '-s', '-c', code, root, command, ...args], { cwd: root, env, timeout: HELPER_TIMEOUTS[command] || 30 * 60e3 });
        const line = String(stdout).trim().split(/\r?\n/).pop() || '';
        try { return JSON.parse(line); } catch (_) { return { ok: false, ...TOOL, details: String(stdout).slice(-2000) }; }
    }

    /** studio.py COMMAND (selftest, update, go-back): its own words, line by line */
    async function studioPy(...args) {
        const py = python();
        if (!py) throw noStudio();
        const r = await run(py, ['-s', path.join(app, 'studio.py'), ...args], { cwd: root, env: pyEnv(), timeout: 30 * 60e3, okCodes: [0, 1] });
        return { ok: r.code === 0, lines: String(r.stdout || '').split(/\r?\n/).filter((l) => l.trim()).slice(-200) };
    }

    function pyEnv() {
        const keep = ['SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER', 'USERNAME', 'USERPROFILE', 'COMPUTERNAME'];
        /** @type {NodeJS.ProcessEnv} */
        const env = {};
        for (const [k, v] of Object.entries(process.env)) if (keep.includes(k.toUpperCase())) env[k] = v;
        const sys = process.env.SystemRoot || 'C:\\Windows';
        return { ...env, PATH: `${sys}\\System32;${sys}`, TEMP: path.join(root, 'tmp'), TMP: path.join(root, 'tmp'), PYTHONUTF8: '1', PYTHONNOUSERSITE: '1', PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' };
    }

    return { python, pyEnv, helper, helperWith, studioPy };
}

module.exports = { createStudioPython, runFile };
