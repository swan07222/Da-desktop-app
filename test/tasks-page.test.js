'use strict';

// The Tasks page (features/tasks/TasksPage.tsx) drawn without a browser: which lists it asks the site for and when, and its two
// buttons for many tasks at once, "download all into Studio" and "upload all finished". Its parts (rows, details, clocks, menus) are stand-ins.

const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { bundle, screen, win, SRC } = require('./window-kit');

const PARTS = {
    'shared/i18n/i18n.ts': 'export const getLang = () => "en"; export const t = (k, v) => v ? k + " " + JSON.stringify(v) : k;',
    'shared/lib/bridge.ts': 'export const call = (...a) => globalThis.__fix.call(...a); export const on = () => () => {}; export const isUnknownChannel = () => false;',
    'shared/lib/api.ts': 'export const post = async () => ({});',
    'shared/lib/moving.ts': 'export const useAllMoving = () => globalThis.__fix.moving;',
    'shared/ui/overlay.tsx': `export const confirm = (...a) => globalThis.__fix.confirm(...a); export const toast = (x) => { if (x) globalThis.__fix.said.push(x); }; toast.error = (x) => { globalThis.__fix.said.push('! ' + x); };`,
    'shared/ui/Menu.tsx': 'export const Menu = (p) => { globalThis.__fix.menu = p.items; return null; };',
    'app/router.ts': 'export const go = async (...a) => { globalThis.__fix.visited.push(a); }; export const reload = () => globalThis.__fix.reload(); export const wasQuiet = () => false;',
    'features/shell/Shell.tsx': 'export const Shell = ({ children }) => children;',
    'features/shell/places.ts': 'export const groupOf = () => null; export const usePlaces = () => ({ projects: [] });',
    'features/work/PlaceTabs.tsx': 'export const PlaceTabs = () => null;',
    'features/tasks/TaskSection.tsx': 'export const Section = (p) => { globalThis.__fix.lists[p.tab] = p; return null; };',
    'features/tasks/TaskDetail.tsx': 'export const Detail = (p) => { globalThis.__fix.detail = p.id; return null; };',
    'features/tasks/LinkOffline.tsx': 'export const LinkOffline = () => null;',
    'features/tasks/Clocks.tsx': 'export const MyClocks = (p) => { globalThis.__fix.clocks = p; return null; };',
    'features/tasks/PreviewDialog.tsx': 'export const PreviewDialog = () => null;',
    'features/tasks/Overlay.tsx': 'export const OverlayDialog = () => null;',
    'features/tasks/taskLists.ts': 'export const loadTab = (href) => globalThis.__fix.loadTab(href);',
    'features/studio/StudioButtons.tsx': `export const showError = (e) => { globalThis.__fix.said.push('! ' + e.message); };`,
    'features/studio/handIn.ts': 'export const sendFromStudio = (...a) => globalThis.__fix.send(...a); export const canSend = (shot) => Boolean(shot?.passed);',
    'features/studio/studio.ts': 'export const useStudio = () => ({ list: globalThis.__fix.studio }); export const shotOfTask = (list, id) => list.find((s) => s.id === id) ?? null;'
};

const row = (id, more = {}) => ({ id, name: id, code: id.toUpperCase(), pkg: `${id}.zip`, claim: 'mine', size: 10, ...more });
const TABS = ['fix', 'todo', 'review', 'approved', 'final'];

/** The page opened on To do; n: how many the site says each tab has; rows: what each tab's list has. w.asked: the lists asked for */
async function page(t, { n = {}, rows = {}, props = {}, fix = {} } = {}) {
    // (first of what is undone after the test: its parts go while there is a window)
    let ui;
    t.after(() => ui?.close());
    const asked = [];
    const answer = (href) => ({ rows: rows[href.split('/work')[1].slice(1) || 'todo'] || [], paged: null, failed: false });
    const { fix: w, page: events } = win(t, {
        lists: {}, moving: {}, studio: [], menu: [], reloads: 0, reload: async () => { w.reloads += 1; }, loadTab: async (href) => { asked.push(href); return answer(href); }, send: async () => 'id', ...fix
    }, { location: { pathname: '/g/work', search: '', hash: '', origin: 'app://m3d', href: 'app://m3d/g/work' }, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), requestAnimationFrame: (f) => f() });
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000_000 });
    const app = await bundle({ stdin: { contents: `export { default as Tasks } from './features/tasks/TasksPage'; export { SharedContext } from './shared/lib/hooks';`, resolveDir: SRC, loader: 'ts' } }, (rel) => PARTS[rel]);
    const given = {
        org: { id: 'g', name: 'Group' }, tab: 'todo', mineOnly: false, production: '', member: true, rows: rows.todo || [], paged: null, qUnread: 0, message: '', errorMsg: '', v: '1', uploaded: null,
        summary: { approved: 0, total: 0 }, tabs: TABS.map((key) => ({ key, n: n[key] ?? (rows[key] || []).length, href: '' })), ...props
    };
    let give;
    const Root = () => { const [p, set] = React.useState(given); give = (more) => set((x) => ({ ...x, ...more })); return React.createElement(app.Tasks, p); };
    const shared = { nav: [], site: {} };
    ui = screen(t, () => React.createElement(app.SharedContext.Provider, { value: shared }, React.createElement(Root)));
    /** What was asked meanwhile was answered, and drawn; ms: later by the clock */
    const settle = async (ms = 0) => { if (ms) t.mock.timers.tick(ms); for (let i = 0; i < 6; i++) { await new Promise((r) => { setImmediate(r); }); ui.now(); } };
    await settle();
    const took = () => asked.splice(0);
    const front = () => TABS.find((k) => w.lists[k]?.shown);
    return { w, ui, events, settle, took, front, give: (more) => { give(more); return settle(); }, ids: (k) => w.lists[k]?.part?.rows.map((r) => r.id), press: (k) => { ui.press(ui.all('button').find((b) => b.props.id === `tab-${k}`)); return settle(); } };
}

// ---------- The lists ----------

test('tasks page: To do is there, Returned is asked for at once, the rest one after the other a little later, empty ones never', async (t) => {
    const p = await page(t, { rows: { todo: [row('a')], fix: [row('f')], review: [row('r')], final: [row('z')] } });
    assert.deepEqual(p.took(), ['/g/work/fix']);
    assert.deepEqual([p.ids('todo'), p.ids('fix'), p.w.lists.review.part], [['a'], ['f'], undefined]);
    await p.settle(2999);
    assert.deepEqual(p.took(), []);
    await p.settle(1);
    assert.deepEqual(p.took(), ['/g/work/review', '/g/work/final'], 'approved has none');
    assert.deepEqual([p.ids('review'), p.ids('final')], [['r'], ['z']]);
    await p.press('review');
    assert.deepEqual([p.front(), p.took()], ['review', []], 'it is there already');
    await p.press('approved');
    assert.deepEqual([p.front(), p.took()], ['approved', ['/g/work/approved']], 'pressed, an empty one is asked for too');
});

test('tasks page: Returned comes first while some of it is for this person', async (t) => {
    const p = await page(t, { rows: { todo: [row('a')], fix: [row('f')] } });
    assert.equal(p.front(), 'fix');
});

test('tasks page: Returned that is all somebody else\'s does not come first; pressed, it stays', async (t) => {
    const theirs = await page(t, { rows: { todo: [row('a')], fix: [row('f', { claim: 'other' })] } });
    assert.equal(theirs.front(), 'todo');
    await theirs.press('fix');
    await theirs.w.lists.fix.onRenew('fix');
    await theirs.settle();
    assert.equal(theirs.front(), 'fix');
});

test('tasks page: one list again, in its place; the page\'s own list is the page again; an answer from before a refresh is dropped', async (t) => {
    const rows = { todo: [row('a')], fix: [row('f')] };
    const p = await page(t, { rows });
    p.took();
    rows.fix = [row('f2')];
    assert.equal(await p.w.lists.fix.onRenew('fix'), true);
    await p.settle();
    assert.deepEqual([p.took(), p.ids('fix'), p.w.reloads], [['/g/work/fix'], ['f2'], 0]);
    assert.equal(await p.w.lists.todo.onRenew('todo'), true);
    assert.deepEqual([p.took(), p.w.reloads], [[], 1]);
    p.w.reload = async () => { throw new Error('away'); };
    assert.equal(await p.w.lists.todo.onRenew('todo'), false);
    const load = p.w.loadTab;
    p.w.loadTab = async () => ({ rows: [], paged: null, failed: true });
    assert.equal(await p.w.lists.fix.onRenew('fix'), false);
    await p.settle();
    assert.deepEqual(p.ids('fix'), ['f2'], 'what was there stays');
    // asked for, then the whole page is refreshed: the old answer comes last and changes nothing
    let late;
    p.w.loadTab = () => new Promise((r) => { late = r; });
    const renewed = p.w.lists.fix.onRenew('fix');
    p.w.loadTab = load;
    p.ui.press('Refresh');
    await p.settle();
    late({ rows: [row('old')], paged: null, failed: false });
    assert.equal(await renewed, true);
    await p.settle();
    assert.deepEqual([p.ids('fix'), p.w.visited], [['f2'], [['/g/work', { keep: true }]]]);
});

test('tasks page: new rows of the page ask for the other lists again after half a minute at the earliest; another group starts anew', async (t) => {
    const rows = { todo: [row('a')], fix: [row('f')] };
    const p = await page(t, { rows });
    p.took();
    await p.settle(29_999);
    p.took();
    await p.give({ rows: [row('b')] });
    assert.deepEqual([p.took(), p.ids('todo')], [[], ['b']]);
    await p.settle(1);
    await p.give({ rows: [row('c')] });
    assert.deepEqual(p.took(), ['/g/work/fix']);
    // another group: the answer still on its way for the old one is not shown in it
    let late;
    const load = p.w.loadTab;
    p.w.loadTab = () => new Promise((r) => { late = r; });
    p.ui.press('Refresh');
    await p.settle();
    p.w.loadTab = load;
    p.w.lists.fix.onPick('f');
    await p.settle();
    assert.equal(p.w.detail, 'f');
    rows.fix = [row('h')];
    await p.give({ org: { id: 'h', name: 'Other' }, rows: [row('x')] });
    late({ rows: [row('f')], paged: null, failed: false });
    await p.settle();
    assert.deepEqual([p.took(), p.ids('fix'), p.ids('todo'), p.w.detail], [['/h/work/fix'], ['h'], ['x'], '']);
});

test('tasks page: a task Studio closed on, named before its list is there, is looked for soon and brought to the front', async (t) => {
    const p = await page(t, { rows: { todo: [row('a')], review: [row('r')] } });
    p.events['m3d:studio-closed']({ detail: { taskId: 'r' } });
    await p.settle();
    assert.equal(p.front(), 'todo');
    p.ui.press('Refresh');
    await p.settle();
    p.took();
    await p.settle(400);
    assert.deepEqual(p.took(), ['/g/work/review'], 'sooner than the 3 s of an ordinary start');
    p.w.lists.review.onHas('review', 'r');
    await p.settle();
    assert.deepEqual([p.front(), p.w.detail], ['review', 'r']);
});

// ---------- Download all ----------

const fetchItem = (p) => p.w.menu[0];

test('download all: my to-do tasks that are not in Studio; asked first, with the size and the clocks; what went and what did not is said', async (t) => {
    const calls = [];
    const asks = [];
    let release;
    const p = await page(t, {
        rows: { todo: [row('a', { size: 1024 * 1024 }), row('b', { size: 1024 * 1024, clockWaits: true, pkg: '' }), row('c', { claim: 'other' }), row('d', { trialOf: 'x' }), row('e')] },
        fix: { studio: [{ id: 'e' }], call: (...a) => { calls.push(a); return new Promise((ok, no) => { release = { ok, no }; }); }, confirm: async (...a) => { asks.push(a); return asks.length > 1; } }
    });
    assert.deepEqual([fetchItem(p).label, fetchItem(p).disabled], ['desk.tasks.fetchAll {"n":2}', false]);
    fetchItem(p).onClick();
    await p.settle();
    assert.equal(asks[0][0], 'desk.tasks.fetchAllAsk {"n":2} desk.tasks.fetchAllSize {"size":"2.0 MB"} desk.tasks.fetchAllClock {"n":1}');
    assert.deepEqual([calls, fetchItem(p).disabled], [[], false], 'no: nothing happens');
    fetchItem(p).onClick();
    await p.settle();
    assert.deepEqual(calls, [['work.toStudioAll', [{ taskId: 'a', name: 'a.zip', code: 'A' }, { taskId: 'b', name: 'b.zip', code: 'B' }]]]);
    assert.equal(fetchItem(p).disabled, true, 'not twice at once');
    release.ok({ failed: [{ taskId: 'b', name: 'B', message: 'taken' }] });
    await p.settle();
    assert.equal(fetchItem(p).disabled, false);
    assert.equal(p.w.said.length, 2);
    assert.equal(p.w.said[0], 'desk.tasks.fetchAllStarted {"n":1}');
    assert.match(p.w.said[1], /^! desk\.tasks\.fetchAllSkipped \{"n":1,/);
    p.w.said.length = 0;
    fetchItem(p).onClick();
    await p.settle();
    release.no(new Error('away'));
    await p.settle();
    assert.deepEqual([p.w.said, fetchItem(p).disabled], [['! away'], false]);
});

test('download all: fifty at a time, and it says that these are not all; a size that is not known is not said', async (t) => {
    const calls = [];
    const asks = [];
    const p = await page(t, { rows: { todo: Array.from({ length: 52 }, (_, i) => row(`t${i}`, i ? {} : { size: 0 })) }, fix: { call: async (...a) => { calls.push(a); return null; }, confirm: async (x) => { asks.push(x); return true; } } });
    fetchItem(p).onClick();
    await p.settle();
    assert.deepEqual([asks, calls[0][1].length, p.w.said], [['desk.tasks.fetchAllAsk {"n":50}'], 50, ['desk.tasks.fetchAllSome {"n":50,"total":52,"max":50}']]);
});

test('download all: with none to download there is nothing to press', async (t) => {
    const none = await page(t);
    assert.deepEqual([fetchItem(none).label, fetchItem(none).disabled], ['desk.tasks.fetchAllNone', true]);
});

// ---------- Upload all ----------

const many = (n) => `desk.tasks.uploadAllN {"n":${n}}`;
const at = (done, n) => `desk.tasks.sending {"done":${done},"n":${n}}`;

test('upload all: my finished shots of To do and Returned, each once, none that is on its way; one after the other, one that fails stops none', async (t) => {
    const sent = [];
    let next;
    const shots = ['a', 'b', 'c', 'd', 'f', 'u'].map((id) => ({ id, package: `pkg-${id}`, passed: id !== 'b' }));
    const p = await page(t, {
        rows: { todo: [row('a'), row('b'), row('c', { claim: 'other' }), row('d', { trialOf: 'x' }), row('u'), row('f')], fix: [row('f'), row('n')] },
        fix: { studio: shots, moving: { u: { up: { id: '1' } }, a: { down: { id: '2' } } }, send: (...a) => { sent.push(a); return new Promise((ok, no) => { next = { ok, no }; }); } }
    });
    p.ui.press(many(2));
    await p.settle();
    assert.deepEqual([sent, p.ui.all('.dk-note').map((x) => p.ui.words([x])).includes(at(1, 2)), Boolean(p.ui.named(many(2)))], [[['a', 'pkg-a']], true, false]);
    // on its way now, so it is no more one to upload: how many there are in all stays what it was
    p.w.moving = { ...p.w.moving, f: { up: { id: '3' } } };
    next.no(new Error('refused'));
    await p.settle();
    assert.deepEqual([sent.at(-1), p.w.said], [['f', 'pkg-f'], ['! refused']]);
    assert.ok(p.ui.words().includes(at(2, 2)));
    p.w.moving = { u: { up: { id: '1' } } };
    next.ok('id');
    await p.settle();
    assert.equal(p.w.said.at(-1), 'desk.tasks.uploadAllStarted {"n":1}');
    assert.ok(p.ui.named(many(2)), 'the button is back');
    // nothing went: nothing is said to have gone
    p.w.said.length = 0;
    p.ui.press(many(2));
    for (let i = 0; i < 2; i++) { await p.settle(); next.ok(''); }
    await p.settle();
    assert.deepEqual(p.w.said, []);
});

test('upload all: "Stop" ends it after the one that is on its way; leaving the page does not', async (t) => {
    const sent = [];
    let next;
    const send = (id) => { sent.push(id); return new Promise((ok) => { next = ok; }); };
    const all = () => ({ rows: { todo: [row('a'), row('b'), row('c')] }, fix: { studio: ['a', 'b', 'c'].map((id) => ({ id, package: id, passed: true })), send } });
    const p = await page(t, all());
    p.ui.press(many(3));
    await p.settle();
    p.ui.press('desk.tasks.stopSending');
    next('id');
    await p.settle();
    assert.deepEqual([sent, p.w.said], [['a'], ['desk.tasks.sendingStopped {"done":1,"n":3}']]);
    // begun again after a stop, it runs to its end, the page gone or not
    sent.length = 0;
    p.w.said.length = 0;
    p.ui.press(many(3));
    await p.settle();
    p.ui.close();
    for (let i = 0; i < 3; i++) { next('id'); for (let k = 0; k < 4; k++) await new Promise((r) => { setImmediate(r); }); }
    assert.deepEqual([sent, p.w.said], [['a', 'b', 'c'], ['desk.tasks.uploadAllStarted {"n":3}']]);
});
