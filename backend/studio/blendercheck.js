// @ts-check
'use strict';

const { execFile } = require('child_process');

/**
 * isBlender(pid): is it a running blender.exe? The answer kept is used while tasklist is asked again in the background, never
 * waited for; isBlender.sure(pid) waits for tasklist (before a process is ended). Until tasklist has said something it is taken
 * for one, to be careful; isBlender.known(pid): it has. onChange(): it is known now, or an answer given before turned out to be
 * another one
 */
function createBlenderCheck(onChange) {
    /** pid → { is, known, at, asking }: one each, as Studio's own window and this app may have started different ones @type {Map<number, any>} */
    const seen = new Map();
    const tasklist = (pid) => new Promise((resolve) => {
        execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 5000 },
            (err, out) => resolve(err ? null : /^"blender\.exe"/im.test(String(out))));
    });
    async function ask(pid) {
        const last = seen.get(pid);
        last.asking = true;
        const is = await tasklist(pid);
        last.asking = false;
        last.at = Date.now();
        // no answer (a very busy PC): what was known stays
        if (is === null || (last.known && is === last.is)) return;
        Object.assign(last, { is, known: true });
        onChange();
    }
    function isBlender(pid) {
        let last = seen.get(pid);
        if (!last) {
            // a process number that has not been asked about for long is another program's by now
            while (seen.size >= 20) seen.delete(seen.keys().next().value);
            last = { is: true, known: false, at: 0, asking: false }; // until tasklist says: the pid is alive
            seen.set(pid, last);
        }
        if (!last.asking && Date.now() - last.at >= 10_000) ask(pid);
        return last.is;
    }
    isBlender.known = (pid) => Boolean(seen.get(pid)?.known);
    isBlender.sure = async (pid) => (await tasklist(pid)) === true;
    return isBlender;
}

module.exports = { createBlenderCheck };
