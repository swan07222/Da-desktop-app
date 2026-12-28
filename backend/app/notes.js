// @ts-check
'use strict';

// Desktop notifications kept until they are closed or clicked: a Notification nobody holds on to is collected by the garbage
// collector, and then its click does nothing (and Windows may drop it from the Action Center).

const kept = new Map();

/** Keep n until it is closed, clicked, answered with one of its buttons, or failed; answers n. about: what it tells of (closeNotes) */
function keepNote(n, about = '') {
    kept.set(n, about);
    const drop = () => { kept.delete(n); };
    for (const ev of ['close', 'click', 'action', 'failed']) n.on(ev, drop);
    return n;
}

/** What they tell of is gone: they go from the screen and the Action Center too */
function closeNotes(about) {
    for (const [n, what] of [...kept]) if (what === about) { kept.delete(n); n.close(); }
}

module.exports = { keepNote, closeNotes, keptNotes: () => kept.size };
