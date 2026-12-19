'use strict';

// The open Studio's heartbeat (tmp/studio-status.json): its long task and progress, and "not responding" once it goes quiet
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStudio } = require('../src/main/studio/studio');

function studioWith(status, pid = process.pid) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d-live-'));
    fs.mkdirSync(path.join(root, 'tmp'), { recursive: true });
    if (status) fs.writeFileSync(path.join(root, 'tmp', 'studio-status.json'), JSON.stringify(status));
    const kept = { studioPid: pid };
    return createStudio({ root, keep: { get: (k, d) => (k in kept ? kept[k] : d), set: (k, v) => { kept[k] = v; }, isBlender: () => true } });
}

test('a fresh heartbeat: the long task and its progress', () => {
    const s = studioWith({ pid: process.pid, at: new Date().toISOString(), busy: 'rendering', progress: 0.42, error: null });
    assert.deepEqual(s.state().live, { busy: 'rendering', progress: 0.42, error: null, stale: false });
});

test('a heartbeat older than 45 s: not responding', () => {
    const s = studioWith({ pid: process.pid, at: new Date(Date.now() - 60_000).toISOString(), busy: null, progress: null });
    assert.equal(s.state().live.stale, true);
});

test('no heartbeat, or one of another Blender: nothing said (an older Studio)', () => {
    assert.equal(studioWith(null).state().live, null);
    assert.equal(studioWith({ pid: 1, at: new Date().toISOString() }).state().live, null);
    assert.equal(studioWith({ pid: process.pid, at: new Date().toISOString(), progress: 7 }).state().live.progress, null, 'a progress out of 0..1 is dropped');
});
