// @ts-check
'use strict';

const { execFile } = require('child_process');

/** isBlender(pid): is it a running blender.exe? onChange(): the answer given before turned out to be another one */
function createBlenderCheck(onChange) {
    // is a pid a running blender.exe? asked of tasklist in the background: the answer kept is used meanwhile, never waited for
    let blenderSeen = { pid: 0, is: false, at: 0 };
    let blenderAsking = false;
    const askBlender = (pid) => {
        if (blenderAsking) return;
        blenderAsking = true;
        execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 5000 }, (err, out) => {
            blenderAsking = false;
            const is = !err && /blender\.exe/i.test(String(out));
            const changed = blenderSeen.pid === pid && blenderSeen.is !== is;
            blenderSeen = { pid, is, at: Date.now() };
            if (changed) onChange();
        });
    };
    return function isBlender(pid) {
        if (blenderSeen.pid !== pid) blenderSeen = { pid, is: true, at: 0 };   // until tasklist says: the pid is alive
        if (Date.now() - blenderSeen.at >= 10_000) askBlender(pid);
        return blenderSeen.is;
    };
}

module.exports = { createBlenderCheck };
