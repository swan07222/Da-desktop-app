'use strict';

// The live task situation (backend/studio/nowshare.js): now.json mapped to POST /api/v1/app/now through site.json, sent on a change
// and at most once a minute, a heartbeat only while working, { studioOpen: false } when Studio closes, nothing while signed
// out, and a 404 (the route not on the site yet) ignored quietly.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createNowShare, bodyOf } = require('../backend/studio/nowshare');

function rig({ status = 200, signed = true } = {}) {
    let t = 1_000_000;
    const timers = [];
    const sent = [];
    const state = { signed, status };
    const share = createNowShare({
        post: async (body) => { sent.push(body); if (state.status !== 200) throw Object.assign(new Error('no'), { status: state.status }); return { ok: true }; },
        siteOf: (pkg) => (pkg === 'p1_t001-1' ? { taskId: 'task-1', org: 'g1', code: 'SH010' } : null),
        signedIn: () => state.signed,
        clock: () => t,
        setTimer: (fn, ms) => { const x = { fn, at: t + ms }; timers.push(x); return x; },
        clearTimer: (x) => { const i = timers.indexOf(x); if (i >= 0) timers.splice(i, 1); }
    });
    /** move the clock on, running the timers that are due */
    const pass = async (ms) => {
        const end = t + ms;
        for (;;) {
            timers.sort((a, b) => a.at - b.at);
            const next = timers[0];
            if (!next || next.at > end) break;
            timers.shift();
            t = Math.max(t, next.at);
            next.fn();
            await new Promise((r) => setImmediate(r));
        }
        t = end;
    };
    return { share, sent, pass, state, timers };
}

const now = (o = {}) => ({ package: 'p1_t001-1', step: 'work', checking: false, check: { outcome: 'passed', score: 4.5, parts: { fail: 0, warn: 1 }, at: 'x' }, active: true, at: 'a', ...o });

test('the body: the task from site.json, the step, the check; a local shot goes without its name', () => {
    assert.deepEqual(bodyOf(now(), { taskId: 'task-1', code: 'SH010' }, true),
        { taskId: 'task-1', code: 'SH010', step: 'work', checking: false, score: 4.5, outcome: 'passed', active: true, studioOpen: true });
    assert.deepEqual(bodyOf(now({ package: 'p9_t001-1', check: null }), null, true),
        { taskId: null, code: null, step: 'work', checking: false, outcome: null, active: true, studioOpen: true }, 'no score: left out, the site answers 400 to a null (J1)');
    assert.deepEqual(bodyOf(now(), null, false), { studioOpen: false });
});

test('sent at once, then at most once a minute; a heartbeat while working; studioOpen false when Studio closes', async () => {
    const { share, sent, pass } = rig();
    share.studio(true);
    share.update(now());
    await pass(0);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].taskId, 'task-1');
    share.update(now({ step: 'check', checking: true }));
    share.update(now({ step: 'check', checking: false }));
    await pass(30_000);
    assert.equal(sent.length, 1, 'changes within the minute wait');
    await pass(30_000);
    assert.equal(sent.length, 2, 'the newest state when the minute is over');
    assert.equal(sent[1].step, 'check');
    assert.equal(sent[1].checking, false);
    await pass(60_000);
    assert.equal(sent.length, 3, 'a heartbeat while active');
    share.update(now({ step: 'check', active: false }));
    await pass(60_000);
    assert.equal(sent.length, 4);
    await pass(10 * 60_000);
    assert.equal(sent.length, 4, 'idle: nothing more');
    share.studio(false);
    await pass(60_000);
    assert.deepEqual(sent.at(-1), { studioOpen: false });
    await pass(10 * 60_000);
    assert.equal(sent.length, 5);
});

test('nothing while signed out; signing in starts again', async () => {
    const { share, sent, pass, state } = rig({ signed: false });
    share.studio(true);
    share.update(now());
    await pass(5 * 60_000);
    assert.equal(sent.length, 0);
    state.signed = true;
    share.reset();
    await pass(0);
    assert.equal(sent.length, 1);
    state.signed = false;
    share.update(now({ step: 'prepare' }));
    await pass(5 * 60_000);
    assert.equal(sent.length, 1, 'signed out: stopped');
});

test('a 404 is ignored quietly and not repeated for the same state', async () => {
    const { share, sent, pass } = rig({ status: 404 });
    share.studio(true);
    share.update(now({ active: false }));
    await pass(0);
    assert.equal(sent.length, 1);
    assert.equal(share.shared().missing, true);
    await pass(10 * 60_000);
    assert.equal(sent.length, 1);
});
