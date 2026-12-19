'use strict';

// Every site call the window makes must be on the main process's list (src/main/shared/rules.js), or the main process
// refuses it and the window only shows "The action failed" (as group chats did up to 1.1.5)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { sitePath } = require('../src/main/shared/rules');

const METHOD = { get: 'GET', getJson: 'GET', post: 'POST', postJson: 'POST', put: 'PUT', putJson: 'PUT' };
const CALL = /\b(get|getJson|post|postJson|put|putJson)\s*(?:<[^()]*?>)?\(\s*(?:path)?([`'])(\/[^`']*)\2/g;

function sources(dir, out = []) {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, f.name);
        if (f.isDirectory()) { if (f.name !== 'dist' && f.name !== 'node_modules') sources(p, out); }
        else if (/\.tsx?$/.test(f.name)) out.push(p);
    }
    return out;
}

test('the window calls only addresses the main process lets through', () => {
    const blocked = [];
    let n = 0;
    for (const file of sources(path.join(__dirname, '..', 'src', 'renderer', 'src'))) {
        const text = fs.readFileSync(file, 'utf8');
        for (const m of text.matchAll(CALL)) {
            // a part chosen at run time (`${action}`) is checked where it is chosen, not here
            if (/\/\$\{\s*action\s*\}/.test(m[3])) continue;
            n++;
            const url = m[3].split('?')[0].replace(/\$\{([^}]*)\}/g, (_, v) => (/seq|\bn\b/i.test(v) ? '7' : 'abc123'));
            if (!sitePath(METHOD[m[1]], url)) blocked.push(`${METHOD[m[1]]} ${m[3]} (${path.basename(file)})`);
        }
    }
    assert.ok(n > 20, `found ${n} calls`);
    assert.deepEqual(blocked, []);
});

test('group chats: make, invite, take out, leave, rename', () => {
    for (const p of ['/chat/api/groups', '/chat/api/c/abc123/members', '/chat/api/c/abc123/members/u1/remove', '/chat/api/c/abc123/leave', '/chat/api/c/abc123/rename']) {
        assert.ok(sitePath('POST', p), p);
    }
});

// calls whose address is built in a variable (`${url}/qc`) are not found by the scan above: listed here
test('calls built from a variable: QC score (read and start)', () => {
    assert.ok(sitePath('GET', '/org1/work/tasks/t1/qc'));
    assert.ok(sitePath('POST', '/org1/work/tasks/t1/qc'));
});
