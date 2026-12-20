'use strict';

// Repeatable local workloads. Keep timing thresholds out of the test suite.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sortConversations } = require('../src/main/chat/chatcache');
const { createStudio } = require('../src/main/studio/studio');

function median(work, repetitions) {
    const samples = Array.from({ length: 9 }, () => {
        const start = performance.now();
        for (let i = 0; i < repetitions; i++) work();
        return performance.now() - start;
    });
    return samples.sort((a, b) => a - b)[4].toFixed(2);
}

const conversations = Array.from({ length: 200 }, (_, i) => ({
    id: 'c' + i,
    last: { at: new Date(1700000000000 + ((i * 127) % 200) * 1000).toISOString() }
}));
const sort = () => sortConversations(conversations, ['c4', 'c50']);
assert.equal(sort()[0].id, 'c4');
console.log('200 conversations, 250 sorts (median ms)', median(sort, 250));

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-bench-'));
try {
    const jobs = path.join(root, 'jobs');
    fs.mkdirSync(jobs);
    for (let i = 0; i < 200; i++) fs.writeFileSync(path.join(jobs, i + '.zip'), 'x');
    const studio = createStudio({ root });
    assert.equal(studio.list().zips.length, 200);
    console.log('200 ZIPs, 10 directory scans (median ms)', median(studio.list, 10));
} finally {
    fs.rmSync(root, { recursive: true, force: true });
}
