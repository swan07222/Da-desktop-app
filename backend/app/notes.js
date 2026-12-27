// @ts-check
'use strict';

// Desktop notifications kept until they are closed or clicked: a Notification nobody holds on to is collected by the garbage
// collector, and then its click does nothing (and Windows may drop it from the Action Center).

const kept = new Set();

/** Keep n until it is closed, clicked, answered with one of its buttons, or failed; answers n */
function keepNote(n) {
    kept.add(n);
    const drop = () => { kept.delete(n); };
    for (const ev of ['close', 'click', 'action', 'failed']) n.on(ev, drop);
    return n;
}

module.exports = { keepNote, keptNotes: () => kept.size };
