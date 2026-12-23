'use strict';

// What Studio writes while it is used: app/settings/now.json (the shot, the step, the check), and changes in jobs/ and finished/

const fs = require('fs');
const path = require('path');
const { NAME_RE } = require('../shared/shots');
const { readJson, same } = require('./files');

const STEPS = ['choose', 'prepare', 'work', 'check'];

/** now.json, checked: only the agreed keys, in their agreed shapes (null when it is not a now.json) */
function cleanNow(v) {
    if (!v || typeof v !== 'object') return null;
    const check = v.check && typeof v.check === 'object' ? {
        outcome: typeof v.check.outcome === 'string' ? v.check.outcome.slice(0, 20) : null,
        score: typeof v.check.score === 'number' && Number.isFinite(v.check.score) ? v.check.score : null,
        parts: v.check.parts && typeof v.check.parts === 'object' ? { fail: Number(v.check.parts.fail) || 0, warn: Number(v.check.parts.warn) || 0 } : null,
        at: typeof v.check.at === 'string' ? v.check.at.slice(0, 40) : null
    } : null;
    return {
        package: typeof v.package === 'string' && NAME_RE.test(v.package) ? v.package : null,
        step: STEPS.includes(v.step) ? v.step : 'choose',
        checking: v.checking === true,
        check,
        active: v.active === true,
        at: typeof v.at === 'string' ? v.at.slice(0, 40) : ''
    };
}

/** The part of now.json the shot list depends on (not the time it was written) */
const listKey = (n) => (n ? [n.package, n.checking, n.active, n.check && [n.check.outcome, n.check.score, n.check.at]] : null);

/** root: Studio's folder; onChange('shots'): the shot list may have changed */
function createNowWatch({ root, onChange, log }) {
    const settings = path.join(root, 'app', 'settings');
    let lastNow; // undefined: the first look always tells
    let watchers = [];
    let poll = null;

    function readNow() {
        const v = readJson(path.join(settings, 'now.json'));
        return v ? cleanNow(v) : null;
    }

    /** Watch now.json (and jobs/, finished/ for the list); fs.watch with a slow poll behind it, since watches can miss */
    /** @type {{ now: NodeJS.Timeout | undefined, shots: NodeJS.Timeout | undefined }} */
    let watchTimers = { now: undefined, shots: undefined };
    function watch(onNow) {
        stopWatching();
        const t = watchTimers;
        const look = () => {
            clearTimeout(t.now);
            t.now = setTimeout(() => {
                const now = readNow();
                if (same(now, lastNow)) return;
                const before = lastNow;
                lastNow = now;
                onNow(now);
                // what the shot list shows follows Studio, also one the app did not start: another shot, a check that began or
                // ended, the tasker leaving (Studio writes it as it closes); not the heartbeat every minute
                if (before !== undefined && !same(listKey(before), listKey(now))) shots();
            }, 150);
        };
        const shots = () => { clearTimeout(t.shots); t.shots = setTimeout(() => onChange('shots'), 500); };
        /** @type {Array<[string, import('node:fs').WatchListener<string>]>} */
        const targets = [[settings, (_e, f) => { if (!f || String(f).startsWith('now.json')) look(); }], [path.join(root, 'jobs'), shots], [path.join(root, 'finished'), shots]];
        for (const [dir, fn] of targets) {
            try {
                fs.mkdirSync(dir, { recursive: true });
                const watcher = fs.watch(dir, { persistent: false }, fn);
                watcher.on('error', err => { log(err); watcher.close(); });
                watchers.push(watcher);
            } catch (err) { log(err); }
        }
        poll = setInterval(look, 5000);
        if (poll.unref) poll.unref();
        look();
    }
    function stopWatching() {
        for (const w of watchers) { try { w.close(); } catch (_) { /* gone */ } }
        watchers = [];
        clearInterval(poll);
        poll = null;
        clearTimeout(watchTimers.now);
        clearTimeout(watchTimers.shots);
        watchTimers = { now: undefined, shots: undefined };
    }

    return { readNow, watch, stopWatching };
}

module.exports = { cleanNow, createNowWatch };
