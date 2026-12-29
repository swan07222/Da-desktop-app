'use strict';

// The role switcher: which rail items a view lists, its start screen, and the cookie the site reads the view from.

const test = require('node:test');
const assert = require('node:assert/strict');
const { load, win } = require('./window-kit');
const { createApi } = require('../backend/net/api');

const account = (roles, more = {}) => ({ id: 'a1', name: 'Li', email: 'li', status: 'active', roles, orgId: 'g', teamId: 't', mustSetPassword: false, ...more });

test('a view lists its own screens; chats, notices, meetings and settings are in every one; one role: everything', async (t) => {
    win(t);
    const { inView } = await load('features/shell/views.ts');
    const items = ['chat', 'notices', 'tasks', 'client', 'studio', 'meet', 'briefs', 'review', 'team', 'settings'];
    const of = (view, o) => items.filter((k) => inView(view, k, o));
    assert.deepEqual(of(''), items);
    assert.deepEqual(of('client'), ['chat', 'notices', 'client', 'meet', 'settings']);
    assert.deepEqual(of('tasker'), ['chat', 'notices', 'tasks', 'studio', 'meet', 'settings']);
    assert.deepEqual(of('review'), ['chat', 'notices', 'studio', 'meet', 'review', 'settings']);
    assert.ok(of('review', { projects: true }).includes('tasks'));
    assert.ok(of('admin').includes('briefs'));
    assert.ok(!of('admin', { leads: true }).includes('briefs'));
});

test('home follows the role chosen on this PC, and one the account has lost is forgotten', async (t) => {
    win(t);
    const { homeHref, saveView } = await load('features/session/session.ts');
    const a = account(['review', 'tasker_online', 'client']);
    assert.equal(homeHref(a), '/g/work');
    saveView('a1', 'review');
    assert.equal(homeHref(a), '/desk/review');
    saveView('a1', 'client');
    assert.equal(homeHref(a), '/client');
    assert.equal(homeHref(account(['tasker_online'])), '/g/work');
});

test('the site is told the role shown with its own cookie, until the next sign-in', () => {
    const api = createApi({ site: () => 'https://x.test', version: '1.0.0', store: { load: () => null, save() {}, clear() {} } });
    const cookie = () => api.clientHeaders().Cookie;
    assert.equal(cookie(), 'm3d_lang=zh');
    api.setView('review');
    assert.equal(cookie(), 'm3d_lang=zh; m3d_view=review');
    api.setView('');
    assert.equal(cookie(), 'm3d_lang=zh');
});
