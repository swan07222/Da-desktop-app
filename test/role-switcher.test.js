'use strict';

// The role switcher: which rail items a view lists, which view is shown, its start screen, and the cookie the site reads the view from.

const test = require('node:test');
const assert = require('node:assert/strict');
const { load, win } = require('./window-kit');
const { createApi } = require('../backend/net/api');

const account = (roles, more = {}) => ({ id: 'a1', name: 'Li', email: 'li', status: 'active', roles, orgId: 'g', teamId: 't', mustSetPassword: false, ...more });

test('each role has its own list of buttons; chats, a new group, meetings, projects and settings are in every one', async (t) => {
    win(t);
    const { inView } = await load('features/shell/views.ts');
    const items = ['tasks', 'client', 'studio', 'briefs', 'review', 'team', 'teams', 'trials'];
    const all = ['chat', 'group', 'meet', 'start', 'hall', 'settings'];
    const of = (view, projects) => items.filter((k) => inView(view, k, projects));
    for (const view of ['admin', 'review', 'leader', 'tasker', 'client']) assert.deepEqual(all.filter((k) => !inView(view, k)), [], view);
    assert.deepEqual(of('admin'), ['briefs', 'review', 'team', 'teams', 'trials']);
    assert.deepEqual(of('review'), ['studio', 'review']);
    assert.deepEqual(of('review', true), ['tasks', 'studio', 'review']);
    assert.deepEqual(of('leader'), ['tasks', 'studio', 'briefs', 'review', 'team', 'teams', 'trials']);
    assert.deepEqual(of('tasker'), ['tasks', 'studio', 'teams', 'trials']);
    assert.deepEqual(of('client'), ['client']);
});

test('the role shown: the one chosen, whatever a page of the site takes for shown; with one role, that one', async (t) => {
    const { fix } = win(t);
    const set = [];
    fix.call = async (channel, ...a) => { if (channel === 'app.setView') set.push(...a); return null; };
    const { useViews } = await load('features/shell/views.ts');
    const { ownView, saveView } = await load('features/session/session.ts');
    assert.equal(ownView(account(['tasker_online']), false), 'tasker');
    assert.equal(ownView(account(['tasker_online']), true), 'leader');
    assert.equal(ownView(account(['client']), false), 'client');
    saveView('a1', 'leader');
    assert.equal(ownView(account(['superadmin', 'leader']), true), 'leader');
    assert.equal(typeof useViews, 'function');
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
