'use strict';

// The account while the app is open, what an offline tasker gets, drafts, and names and words (the check of 2026-12-27)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { SRC, load, win, wait, hooks, elements } = require('./window-kit');
const { sitePath } = require('../backend/shared/rules');
const { whoMade } = require('../backend/team/reviewlist');

const BOB = { id: 'bob', name: 'Bob', email: 'b@x.test', status: 'active', roles: ['tasker_online'], orgId: 'g1', teamId: 't1', mustSetPassword: false };

test('every address the window names in a call to the site is let through (D4)', () => {
    const files = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(d, e.name)] : []));
    const CALLS = [[/startDownload\(/, ['file']], [/const \w+_URL = /, ['file']], [/getJson(?:<[^(]*>)?\(/, ['GET']], [/post(?:Json)?(?:<[^(]*>)?\(/, ['POST']], [/<Form[^>]* action=\{?/, ['form', 'page']]];
    const bad = [];
    let n = 0;
    for (const f of files(SRC)) {
        const text = fs.readFileSync(f, 'utf8');
        for (const [call, kinds] of CALLS) {
            for (const m of text.matchAll(new RegExp(`${call.source}(?:path)?(['"\`])(/[^'"\`]*)\\1`, 'g'))) {
                // (a part that is filled in: a query is left out, any other is one id)
                const url = m[2].replace(/\$\{(?:before|inConv|kind)[^}]*\}|\$\{[^}]*\?[^}]*\}+.*$/g, '').replace('${action}', 'leave').replace(/\$\{[^}]*\}/g, '1').split('?')[0];
                n += 1;
                if (!kinds.some((k) => sitePath(k, url))) bad.push(`${path.basename(f)}: ${m[2]}`);
            }
        }
    }
    assert.ok(n > 30, String(n));
    assert.deepEqual(bad, []);
    assert.ok(sitePath('file', '/work/tasker-kit.zip'));
});

test('a new account without a team starts in Messages; admins, reviewers and clients need no team', async (t) => {
    win(t);
    const { homeHref, noTeam } = await load('features/session/session.ts');
    const none = (...roles) => ({ ...BOB, teamId: '', roles });
    assert.deepEqual([noTeam(none()), noTeam(none('tasker_online')), noTeam(none('client')), noTeam(none('admin')), noTeam(none('review')), noTeam(BOB)], [true, false, false, false, false, false]);
    assert.ok(noTeam({ ...none('tasker_online'), orgId: '' }));
    assert.equal(homeHref({ ...none(), orgId: '' }), '/chat');
    // one who left their team works on alone, in the site's group for that: their tasks, not "join a team"
    const alone = { ...none('tasker_online'), orgId: 'individual' };
    assert.deepEqual([noTeam(alone), homeHref(alone)], [false, '/individual/work']);
    assert.equal(homeHref({ ...alone, roles: ['tasker_offline'] }), '/desk/studio');
});

test('home: a work group\'s tasks for who works online there, Studio for an offline tasker, whose list is on the website (D3)', async (t) => {
    win(t);
    const { homeHref, worksInGroup } = await load('features/session/session.ts');
    const home = (...roles) => homeHref({ ...BOB, roles });
    assert.deepEqual([home('tasker_online'), home('admin'), home('tasker_offline'), home('tasker_online', 'tasker_offline')], ['/g1/work', '/desk/team', '/desk/studio', '/g1/work']);
    assert.deepEqual([home('tasker_offline', 'review'), home('client'), homeHref({ ...BOB, orgId: '' })], ['/desk/review', '/client', '/chat']);
    assert.ok(!worksInGroup({ ...BOB, roles: ['tasker_offline'] }));
});

test('a page the app opens by itself is never opened in the browser; one the person pressed is (D3)', async (t) => {
    const { fix } = win(t);
    const outside = [];
    globalThis.location = { href: 'http://m3d/g1/work', origin: 'http://m3d', pathname: '/g1/work', search: '', hash: '' };
    t.after(() => { delete globalThis.location; });
    window.scrollY = 0;
    fix.call = async (channel, ...a) => { if (channel === 'app.openExternal') outside.push(a[0]); return channel === 'site.visit' ? { external: '/g1/offline' } : null; };
    const { visit } = await load('app/router.ts', { 'shared/lib/downloads.ts': 'export const startDownload = () => {};', 'app/net.ts': 'export const encode = async () => null;' });
    assert.equal(await visit('http://m3d/g1/work', { own: true }), null);
    assert.deepEqual(outside, []);
    await visit('http://m3d/g1/work');
    assert.deepEqual(outside, ['http://m3d/g1/offline']);
});

const WATCH = {
    'app/router.ts': 'const f = globalThis.__fix; export const go = async (x) => { f.did.push("go " + x); }; export const reload = async () => { f.did.push("reload"); }; export const setShared = (s) => { f.did.push("menu " + s.nav.length); };',
    'features/chat/people.ts': 'export const refreshPeople = async () => { globalThis.__fix.did.push("people"); };',
    'features/review/review.ts': 'export const loadReview = async () => { globalThis.__fix.did.push("review"); };',
    'features/shell/rights.ts': 'export const askRightsAgain = () => { globalThis.__fix.did.push("rights"); };',
    'features/team/teamNow.ts': 'export const loadTeamNow = async () => { globalThis.__fix.did.push("team"); }; export const canWatch = async () => false;',
    'shared/lib/live.ts': 'export const usePoll = (f) => { globalThis.__fix.poll = f; }; export const useReconnect = () => {}; export const useLiveSoon = () => {};',
    'shared/i18n/words.ts': 'export const w = () => ({ accountChanged: "changed" });'
};

test('another role or work group given while the app is open: the rail, the lists and the people follow without a reload (J7, J9, J11)', async (t) => {
    const { fix } = win(t);
    globalThis.location = { pathname: '/g1/work/fix' };
    t.after(() => { delete globalThis.location; });
    let now = BOB;
    fix.did = [];
    fix.call = async (channel) => (channel === 'auth.me' ? now : channel === 'site.visit' ? { page: { shared: { me: null, nav: [1, 2] } } } : null);
    const app = await load('features/session/AccountWatch.tsx', { ...WATCH, 'features/session/session.ts': `
        let s = { kind: 'online', account: ${JSON.stringify(BOB)} };
        export const session = globalThis.__fix.session = { get: () => s, set: (x) => { s = x; } };
        export const accountDoubt = { get: () => 0, subscribe: () => () => {} };
        export const homeHref = (a) => '/' + a.orgId + '/work';` });
    const stopped = [];
    const draw = hooks(t);
    draw(() => app.AccountWatch({ stopped: (a) => stopped.push(a.status) }));
    const look = async () => { fix.did.length = 0; fix.said.length = 0; await fix.poll(); return [...fix.did].sort(); };

    assert.deepEqual(await look(), [], 'nothing changed: nothing is asked again');
    now = { ...BOB, roles: ['tasker_online', 'review'] };
    assert.deepEqual(await look(), ['menu 2', 'people', 'reload', 'review', 'rights', 'team']);
    assert.deepEqual([fix.said, fix.session.get().account.roles], [['changed'], now.roles]);
    now = { ...now, roles: ['review', 'tasker_online'] };
    assert.deepEqual(await look(), [], 'the same roles in another order');
    now = { ...now, orgId: 'g2', teamId: 't2' };
    assert.deepEqual(await look(), ['go /g2/work', 'menu 2', 'people', 'review', 'rights', 'team'], 'the old group\'s tasks are left');
    globalThis.location.pathname = '/chat/c/c1';
    now = { ...now, orgId: 'g3' };
    assert.ok((await look()).includes('reload'), 'another screen stays');
    now = { ...now, status: 'suspended' };
    await look();
    assert.deepEqual(stopped, ['suspended']);
    now = { ...BOB, id: 'someone' };
    assert.deepEqual(await look(), [], 'an answer for another sign-in');
});

test('the people list is asked for again when it is opened and older than a minute; the old one stays until the new one is there (J11)', async (t) => {
    const { fix } = win(t);
    const asked = [];
    fix.getJson = (url) => new Promise((ok, no) => { asked.push({ url, ok, no }); });
    t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
    const p = await load('features/chat/people.ts');
    const names = (x) => x.people?.people.map((y) => y.name);
    const open = () => hooks(t)(() => p.usePeopleList());
    open();
    asked[0].ok({ people: [{ name: 'Ann' }], ownTeam: '' });
    await wait();
    assert.deepEqual([names(open()), asked.length], [['Ann'], 1]);
    t.mock.timers.setTime(1e12 + 61_000);
    assert.deepEqual([names(open()), asked.length], [['Ann'], 2]);
    asked[1].no(new Error('away'));
    await wait();
    assert.deepEqual([names(open()), open().failed], [['Ann'], false], 'no answer: what is there stays');
    // told of a change while one is under way: that answer is from before it
    const again = p.refreshPeople();
    asked.at(-1).ok({ people: [{ name: 'Ann' }, { name: 'Bob' }], ownTeam: '' });
    await again;
    asked[2].ok({ people: [{ name: 'Ann' }], ownTeam: '' });
    await wait();
    assert.deepEqual(names(open()), ['Ann', 'Bob']);
});

test('a shot I gave up leaves the list without a word; one that somebody took away stays, and is said not to be there (J3)', async (t) => {
    const { fix } = win(t);
    let ids = ['a', 'b', 'c'];
    fix.getJson = async () => ({ taskIds: ids });
    const { useRows } = await load('features/tasks/useRows.ts', { 'app/router.ts': 'export const reload = async () => null;', 'shared/lib/moving.ts': 'export const movingNow = () => ({});', 'features/tasks/rowText.ts': 'export const gaveUp = globalThis.__fix.gaveUp = new Set();' });
    const base = ids.map((id) => ({ id, claim: 'mine', state: 'fix' }));
    const draw = hooks(t);
    const see = () => draw(() => useRows('g', 'fix', base));
    const after = async () => { await fix.live(); await wait(5); const l = see(); return [l.rows.map((r) => r.id), Object.keys(l.gone)]; };
    see();
    fix.gaveUp.add('a');
    assert.deepEqual(await after(), [['a', 'b', 'c'], []], 'the site still has it');
    fix.gaveUp.add('a');
    ids = ['c'];
    assert.deepEqual(await after(), [['b', 'c'], ['b']]);
    assert.doesNotMatch(fs.readFileSync(path.join(SRC, 'shared', 'i18n', 'locales', 'en.json'), 'utf8'), /Removed by the dispatcher|The dispatcher removed it/);
});

test('names of roles: a tasker who works both ways is "Tasker" once, a team leader is said to be one (D11)', async (t) => {
    win(t);
    const { roleTag, roleText } = await load('features/chat/people.ts');
    assert.deepEqual([roleText('Tasker · online, Tasker · offline'), roleText('作业员（在线）、作业员（离线工具）、检视'), roleText('Review, Tasker · offline'), roleText('')],
        ['Tasker', '作业员、检视', 'Review, Tasker', '']);
    const lead = { roles: 'Tasker · online', groups: [{ key: 't', kind: 'team', name: 'Harbor', lead: true }] };
    assert.deepEqual([roleTag(lead), roleTag({ ...lead, groups: [{ ...lead.groups[0], lead: false }] }), roleTag(undefined)], ['chat.dialogs.teamLeader', 'Tasker', '']);
});

test('a hidden worker, and dates: said in one way (D11)', async (t) => {
    win(t);
    assert.deepEqual(['Harbor team → — · name hidden', '海港组 → —', 'Harbor team → Ann', 'name hidden'].map(whoMade), ['Harbor team · name hidden', '海港组', 'Harbor team → Ann', 'name hidden']);
    const { fmtTimeFull, fmtMinute } = await load('shared/lib/format.ts');
    const at = '2026-12-27T15:35:46Z';
    assert.deepEqual([fmtTimeFull(at), fmtMinute(at), fmtTimeFull('')], ['2026/12/27 23:35', '2026/12/27 23:35', '']);
});

test('my plan: numbers that were typed and not saved are there again after another screen, and are gone once the site took them (D7)', async (t) => {
    win(t);
    const PLAN = { 'shared/lib/hooks.ts': 'export const useShared = () => ({ me: { id: "ann" } });', 'features/shell/Shell.tsx': 'export const Shell = "shell";', 'shared/ui/form.tsx': 'export const Form = "form"; export const Submit = "button";', 'shared/ui/bits.tsx': 'export const cx = (...a) => a.filter(Boolean).join(" "); export const Flash = "flash";' };
    const { default: Plan } = await load('features/account/PlanPage.tsx', PLAN);
    const week = { id: 'this', days: [{ day: '2026-12-28', value: 3, locked: true }, { day: '2026-12-29', value: 4, locked: false }] };
    /** The page opened anew; field(): the number of the day still open */
    const open = (value = 4) => {
        const draw = hooks(t);
        const see = () => draw(() => Plan({ weeks: [{ ...week, days: [week.days[0], { ...week.days[1], value }] }], today: '2026-12-28', updatedAt: '', flash: '', invalidDays: [] }));
        const of = (type) => elements(see(), (x) => x.type === type)[0];
        return { field: () => of('input').props, form: () => of('form').props, text: () => JSON.stringify(see()) };
    };
    const a = open();
    a.field().onChange({ target: { value: '9' } });
    assert.equal(a.field().value, '9');
    const b = open();
    assert.equal(b.field().value, '9');
    assert.match(b.text(), /page\.plan\.notSavedYet/);
    b.form().after({ props: { flash: 'invalid' } });
    assert.equal(open().field().value, '9', 'the site did not take it');
    b.form().after({ props: { flash: 'saved' } });
    const c = open(9);
    assert.equal(c.field().value, '9');
    assert.doesNotMatch(c.text(), /notSavedYet/);
    assert.equal(open(5).field().value, '5');
});

test('half pay of a shot taken again after its full-pay time: said so, without a time that is not its end', async () => {
    const { halfWhy } = await load('features/tasks/rowText.ts');
    const why = (o) => halfWhy({ halfReasons: [{ kind: 'late', at: null, n: 0, by: '', ...o }] });
    assert.match(why({ retaken: true, at: Date.now() }), /halfWhyRetaken/);
    assert.match(why({ at: Date.now() }), /halfWhyLateAt/);
    assert.match(why({}), /halfWhyLate[^A]/);
});
