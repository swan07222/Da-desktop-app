'use strict';

// What the window says where it used to say nothing, or the wrong thing (docs/ui-review-2026-12-30.md M3 and M9)

const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { load, win, screen } = require('./window-kit');

const HOUR = 3600e3;
const row = (o = {}) => ({ id: 't1', code: 'T1', pkg: 'p_1', name: 'P · T1', project: 'P', file: 'a.mp4', state: 'todo', claim: 'mine', sub: null, size: 10, rejected: '', compare: '', canAppeal: false, canFinalAbandon: false, giveUp: 'group', giveUpFeeMinor: 0, claimDue: null, dueMs: 0, ...o });

test('tasks: my shot past its full-pay time says what it pays now; only one past a real due date is "Overdue"', async (t) => {
    win(t);
    const { Row } = await load('features/tasks/Row.tsx', { 'features/chat/ask.ts': 'export const askAboutShot = () => {};', 'shared/lib/downloads.ts': 'export const startDownload = () => {};' });
    const show = (r) => {
        const ui = screen(t, () => React.createElement(Row, { r, org: 'o', tab: 'todo', member: false, hidden: false, gone: false, onCompare() {}, onDownload() {}, onRefresh() {}, onReread() {} }));
        const words = ui.words();
        ui.close(); // (while the window's page is still there)
        return words;
    };
    const half = show(row({ claimDue: { halfPayAt: Date.now() - HOUR, releaseAt: Date.now() + 20 * HOUR }, dueMs: Date.now() + 40 * HOUR }));
    assert.match(half, /Half pay now/);
    assert.doesNotMatch(half, /Overdue/);
    assert.match(show(row({ claim: 'other', dueMs: Date.now() - HOUR })), /Overdue/);
});
