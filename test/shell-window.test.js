'use strict';

// The window's side of the fixes in sign-in, updates, Studio's state, search and settings (2026-12-26): the real screens of
// frontend/src, drawn without a page, on a made-up main process. The number behind a test is the defect it stands for.
// (What the main process does itself: shell-fixes.test.js.)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const React = require('react');
const { SRC, load, win } = require('./window-kit');

const later = () => new Promise((r) => { setImmediate(r); });
const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
const ELEMENT = { focus() {}, scrollIntoView() {}, contains: () => false, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} };

/**
 * A screen with React's hooks played for it, every component with its own state (kept by its place, as React does).
 * draw(): what is on it now, after everything that was going on; then text(), find() and press() look at that
 */
function screen(t, m, root) {
    const parts = new Map();
    const given = [];
    let on = null;
    let seen;
    let effects;
    let tree = [];
    const slot = (make) => { const i = on.at++; if (!(i in on.slots)) on.slots[i] = make(); return on.slots[i]; };
    const effect = (run, deps) => { const s = slot(() => ({})); if (!same(s.deps, deps)) effects.push(() => { s.end?.(); s.end = run(); s.deps = deps; }); };
    const played = {
        useState: (first) => { const s = slot(() => ({ v: typeof first === 'function' ? first() : first })); return [s.v, (v) => { s.v = typeof v === 'function' ? v(s.v) : v; }]; },
        useRef: (v) => slot(() => ({ current: v })),
        useMemo: (make, deps) => { const s = slot(() => ({})); if (!same(s.deps, deps)) { s.v = make(); s.deps = deps; } return s.v; },
        useCallback: (f, deps) => played.useMemo(() => f, deps),
        useContext: (c) => given.findLast(([x]) => x === c)?.[1] ?? c._currentValue,
        useSyncExternalStore: (_subscribe, get) => { slot(() => 0); return get(); },
        useId: () => slot(() => `id${parts.size}`),
        useEffect: effect, useLayoutEffect: effect
    };
    for (const [name, f] of Object.entries(played)) t.mock.method(React, name, f);
    const walk = (node, place) => {
        if (node === null || node === undefined || typeof node === 'boolean') return [];
        if (Array.isArray(node)) return node.flatMap((x, i) => walk(x, `${place}/${x?.key ?? i}`));
        if (typeof node !== 'object') return [String(node)];
        const { type, props } = node;
        if (!type || type === React.Fragment) return walk(props?.children, place);
        if (type.$$typeof === Symbol.for('react.context')) {
            given.push([type, props.value]);
            try { return walk(props.children, place); } finally { given.pop(); }
        }
        if (typeof type === 'string') {
            if (props.ref) props.ref.current = ELEMENT;
            return [{ type, props, inside: walk(props.children, `${place}/${type}`) }];
        }
        const f = type.type || type;
        const id = `${place}/${f.name}:${node.key ?? ''}`;
        const before = on;
        on = parts.get(id) || { slots: [], at: 0 };
        on.at = 0;
        parts.set(id, on);
        seen.add(id);
        const drawn = f(props);
        on = before;
        return walk(drawn, id);
    };
    const gone = (id) => { for (const s of parts.get(id).slots) s?.end?.(); parts.delete(id); };
    m.ends.push(() => { for (const id of [...parts.keys()]) gone(id); });
    const all = (nodes = tree) => nodes.flatMap((n) => (typeof n === 'string' ? [] : [n, ...all(n.inside)]));
    const words = (nodes) => nodes.map((n) => (typeof n === 'string' ? n : ` ${words(n.inside)} `)).join('').replace(/\s+/g, ' ').trim();
    const name = (el) => el.props['aria-label'] || words(el.inside);
    const o = {
        async draw() {
            for (let i = 0; i < 12; i++) {
                seen = new Set();
                effects = [];
                tree = walk(root(), '');
                for (const id of [...parts.keys()]) if (!seen.has(id)) gone(id);
                for (const run of effects) run();
                await later();
            }
            return o;
        },
        text: () => words(tree),
        find: (pick) => all().filter(pick),
        one: (pick) => { const found = all().filter(pick); assert.equal(found.length, 1, `one of them on: ${words(tree)}`); return found[0]; },
        words: (el) => words(el.inside),
        buttons: () => all().filter((el) => el.type === 'button').map(name),
        async press(label) {
            const b = o.one((el) => el.type === 'button' && name(el) === label);
            assert.ok(!b.props.disabled, `${label} can be pressed`);
            b.props.onClick({ preventDefault() {} });
            await o.draw();
        },
        /** What a person types into the form's boxes, by their names, and Enter */
        async submit(typed) {
            const form = o.one((el) => el.type === 'form');
            const boxes = all(form.inside).filter((el) => el.props.name).map((el) => el.props.name);
            assert.deepEqual(Object.keys(typed).filter((k) => !boxes.includes(k)), [], `boxes: ${boxes}`);
            form.props.onSubmit({ preventDefault() {}, currentTarget: typed });
            await o.draw();
        }
    };
    return o;
}

/** answers: what the main process says to each channel (a value, or a function of what it is given); a refusal is a rejected { status, code, … } */
function world(t, answers = {}, more = {}) {
    const asked = [];
    const heard = {};
    const listening = {};
    // (before the page and the bridge go: what is on screen still says goodbye to them)
    const ends = [];
    t.after(() => { for (const end of ends) end(); });
    const { fix, kept } = win(t, { outside: [], went: [], confirmed: [], page: () => null, ...more });
    fix.confirm = async (text) => { fix.confirmed.push(text); return true; };
    Object.assign(globalThis.window, {
        m3d: {
            invoke: async (channel, ...args) => { asked.push([channel, ...args]); const a = answers[channel]; return (typeof a === 'function' ? a(...args) : a) ?? null; },
            on: (event, f) => { (heard[event] ||= new Set()).add(f); return () => heard[event].delete(f); }
        },
        scrollTo() {},
        addEventListener: (k, f) => { (listening[k] ||= new Set()).add(f); }, removeEventListener: (k, f) => { listening[k]?.delete(f); },
        dispatchEvent: (e) => { for (const f of [...(listening[e.type] || [])]) f(e); }
    });
    const put = (k, value) => {
        const had = Object.getOwnPropertyDescriptor(globalThis, k);
        Object.defineProperty(globalThis, k, { configurable: true, writable: true, value });
        t.after(() => { if (had) Object.defineProperty(globalThis, k, had); else delete globalThis[k]; });
    };
    put('location', { pathname: '/index.html', search: '', hash: '', href: 'app://m3d/index.html' });
    put('history', { replaceState() {}, pushState() {} });
    put('FormData', class { constructor(typed) { this.typed = typed; } get(k) { return this.typed[k] ?? null; } });
    /** tell(event, data): the main process says something; happens(type): an event of the page (a key, focus) */
    fix.tell = (event, data) => { for (const f of [...(heard[event] || [])]) f(data); };
    return { fix, kept, asked, ends, tell: fix.tell, happens: (type, e = {}) => { window.dispatchEvent({ type, preventDefault() {}, ...e }); } };
}

const REAL_BRIDGE = { 'shared/lib/bridge.ts': null };
const ROUTER = `const f = () => globalThis.__fix;
    export const chatIdOf = () => null; export const chatPath = (id) => '/chat/c/' + id; export const forgetPage = () => {}; export const isAppPage = (p) => /^\\/(g|desk|chat)\\//.test(p);
    export const wasQuiet = () => false; export const onPage = () => () => {}; export const setOfflineShared = () => {}; export const startRouter = () => {}; export const reload = async () => null;
    export const deskPage = (p) => ({ page: 'desk-' + p.slice(6), shared: {}, props: {} }); export const openOutside = (x) => { f().outside.push(x); }; export const setShared = () => {};
    export const go = async (href) => { f().went.push(href); };
    export const visit = async (href) => { f().visited.push(href); const out = f().page(href); if (out?.code) throw out; return out || { page: 'tasks', shared: {}, props: {} }; };`;
const AROUND = {
    ...REAL_BRIDGE, 'app/router.ts': ROUTER,
    'app/PageHost.tsx': `export const dropCss = () => {}; export const swapCss = async () => {}; export const mirrorTransfers = () => {}; export const Hosts = () => null;
        export const prepare = async (page) => page; export const SiteApp = ({ first }) => 'SCREEN: ' + first.page;`,
    'features/settings/SettingsPage.tsx': 'export const SettingsPage = () => "SCREEN: settings";',
    'features/studio/StudioPage.tsx': 'export const StudioPage = () => "SCREEN: studio";',
    'features/shell/Shell.tsx': 'export const lastPath = () => ""; export const Shell = ({ children }) => children;',
    'features/session/AccountWatch.tsx': 'export const AccountWatch = () => null;',
    'features/calls/callStore.ts': 'export const calls = () => ({ get: () => ({}), leave: async () => {} });',
    'features/review/review.ts': 'export const forgetReview = () => {};',
    'features/team/teamNow.ts': 'export const forgetTeamNow = () => {}; export const canWatch = async () => false;'
};
const ACCOUNT = { id: 'u1', name: 'Li Na', email: 'li@x.test', status: 'active', roles: ['artist'], orgId: 'g', teamId: '', mustSetPassword: false };
const INFO = { version: '1.1.12', site: 'https://own.test', builtIn: true, lang: 'en', packaged: true, kept: false, update: null, transferLimit: 2 };
const words = async () => { globalThis.__fix ??= {}; return (await load('shared/i18n/words.ts')).w(); };

/** The whole window, as it is after its start */
async function started(t, answers, more) {
    const m = world(t, { 'app.info': INFO, ...answers }, more);
    const { App } = await load('app/Root.tsx', AROUND);
    const s = await screen(t, m, () => React.createElement(App)).draw();
    return { ...m, s };
}

// ---------- Signing in (7, 13, 14, 15, 16) ----------

test('a sign-in that ended by itself says why on the sign-in screen, also at a start; one the person ended does not (13)', async (t) => {
    const EN = await words();
    const a = await started(t, { 'app.info': { ...INFO, kept: true }, 'auth.resume': () => { globalThis.__fix.tell('signed-out', { why: 'ended' }); return null; } });
    assert.ok(a.s.text().includes(EN.signInEnded), a.s.text());
    await a.s.press(EN.join);
    assert.ok(!a.s.text().includes(EN.signInEnded), 'a new account is another matter');
    a.tell('signed-out', { why: '' });
    await a.s.draw();
    assert.ok(a.s.text().includes(EN.signIn) && !a.s.text().includes(EN.signInEnded));
});

test('settings that could not be read say so on the sign-in screen (20)', async (t) => {
    const EN = await words();
    const a = await started(t, { 'app.info': { ...INFO, restarted: true } });
    assert.ok(a.s.text().includes(EN.settingsRestarted), a.s.text());
});

test('a kept sign-in the site could not be asked about keeps the person in, says what is in the way, and "Try again" goes on (14)', async (t) => {
    const EN = await words();
    const clock = { zh: '电脑时间不对', en: 'The clock of this PC is wrong.' };
    const a = await started(t, {
        'app.info': { ...INFO, kept: true }, 'auth.resume': { account: ACCOUNT, offline: true, ...clock },
        'auth.me': () => (a.back ? ACCOUNT : Promise.reject({ status: 0, code: 'network', message: '', zh: '代理要密码', en: 'The proxy asks for a password.' }))
    });
    assert.ok(a.s.text().includes(clock.en), a.s.text());
    assert.ok(!a.s.buttons().includes(EN.join), 'not the sign-in screen');
    await a.s.press(EN.retry);
    assert.ok(a.s.text().includes('The proxy asks for a password.'), 'what is in the way now');
    a.back = true;
    await a.s.press(EN.retry);
    assert.equal(a.s.text(), 'SCREEN: tasks');
});

test('"Sign out" while the site is away or the account waits asks first, like everywhere else (15)', async (t) => {
    const EN = await words();
    const a = await started(t, { 'app.info': { ...INFO, kept: true }, 'auth.resume': { account: ACCOUNT, offline: true }, 'auth.logoutCheck': { notUploaded: [{ package: 'p', code: 'A-7' }], transfers: 0 } });
    a.fix.confirm = async (text) => { a.fix.confirmed.push(text); return false; };
    await a.s.press(EN.signOut);
    assert.match(a.fix.confirmed[0] || '', /A-7/);
    assert.ok(!a.asked.some(([c]) => c === 'auth.logout'), 'they said no');
});

test('a password the site wants chosen is chosen in the app: nothing else opens before, no browser either, and then the work does (7)', async (t) => {
    const EN = await words();
    const account = { ...ACCOUNT, mustSetPassword: true };
    let tries = 0;
    const a = await started(t, {
        'app.info': { ...INFO, kept: true }, 'auth.resume': { account }, 'auth.passwordForm': { forced: true, askName: true, askCurrent: false, min: 8, email: 'li@x.test' },
        'auth.setPassword': () => (++tries === 1 ? Promise.reject({ status: 400, code: 'password-refused', message: 'This password is too common.' }) : ACCOUNT)
    });
    assert.deepEqual([a.s.one((el) => el.type === 'h1').inside, a.fix.visited], [[EN.pwTitle], []]);
    assert.ok(a.s.text().includes(EN.pwRule(8)));
    await a.s.submit({ name: 'Li Na', password: 'one-two-three', confirm: 'one-two-thre' });
    assert.ok(a.s.text().includes(EN.pwDiffer));
    assert.equal(tries, 0);
    await a.s.submit({ name: 'Li Na', password: 'password', confirm: 'password' });
    assert.ok(a.s.text().includes('This password is too common.'), 'the site\'s own words');
    await a.s.submit({ name: ' Li Na ', password: 'one-two-three', confirm: 'one-two-three' });
    assert.deepEqual(a.asked.findLast(([c]) => c === 'auth.setPassword')[1], { password: 'one-two-three', confirm: 'one-two-three', name: 'Li Na', current: '' });
    assert.deepEqual([a.s.text(), a.fix.said, a.fix.outside], ['SCREEN: tasks', [EN.pwSaved], []]);
});

test('the site asks for a new password later on: the step takes the screens\' place at once, and comes by itself when the site was away (7)', async (t) => {
    const EN = await words();
    let away = true;
    const form = { forced: true, askName: false, askCurrent: true, min: 8, email: 'li@x.test' };
    const a = await started(t, {
        'app.info': { ...INFO, kept: true }, 'auth.resume': { account: ACCOUNT },
        'auth.passwordForm': () => (away ? Promise.reject({ status: 0, code: 'network', message: '' }) : form)
    });
    assert.equal(a.s.text(), 'SCREEN: tasks');
    a.tell('password-needed', {});
    await a.s.draw();
    assert.equal(a.s.one((el) => el.type === 'h1').inside[0], EN.pwTitle);
    assert.ok(a.s.text().includes(EN.errNetwork) && a.s.buttons().includes(EN.retry));
    away = false;
    a.tell('net', { online: false });
    await a.s.draw();
    assert.ok(a.s.buttons().includes(EN.retry));
    a.tell('net', { online: true });
    await a.s.draw();
    assert.deepEqual(a.s.find((el) => el.props.name).map((el) => el.props.name), ['current', 'password', 'confirm']);
    assert.deepEqual([a.fix.said, a.fix.outside], [[], []]);
});

test('an account whose sign-in does not say so: the first screen the site refuses leads to that step (7)', async (t) => {
    const EN = await words();
    const a = await started(t, { 'app.info': { ...INFO, kept: true }, 'auth.resume': { account: ACCOUNT }, 'auth.passwordForm': { forced: true, askName: false, askCurrent: false, min: 8, email: '' } },
        { page: () => ({ status: 403, code: 'password-needed', message: 'x' }) });
    assert.equal(a.s.find((el) => el.type === 'h1')[0]?.inside[0], EN.pwTitle);
    assert.deepEqual([a.fix.said, a.fix.outside], [[], []]);
});

test('"Forgot password?" says who can help and opens the website\'s reset page; no email code (16)', async (t) => {
    const EN = await words();
    const a = await started(t, { 'app.openExternal': true });
    await a.s.press(EN.forgotPassword);
    assert.equal(a.s.one((el) => el.type === 'h1').inside[0], EN.forgotTitle);
    assert.ok(a.s.text().includes(EN.forgotLead) && a.s.text().includes(EN.forgotByEmail));
    await a.s.press(EN.forgotOnSite);
    assert.deepEqual(a.asked.at(-1), ['app.openExternal', '/login/forgot']);
    await a.s.press(EN.backToSignIn);
    assert.ok(a.s.buttons().includes(EN.forgotPassword));
});

test('sign in and Create account go by account name, never an email box; a bad name or two different passwords are said here', async (t) => {
    const EN = await words();
    const a = await started(t, { 'auth.join': { account: ACCOUNT }, 'auth.login': { pendingToken: 'p1' } });
    const boxes = () => a.s.find((el) => el.type === 'input').map((el) => el.props.type);
    assert.ok(!boxes().includes('email'));
    await a.s.press(EN.join);
    assert.ok(!boxes().includes('email'));
    const form = { account: 'li na', name: 'Li Na', password: 'long enough 1', confirm: 'long enough 1', note: '' };
    await a.s.submit(form);
    await a.s.draw();
    assert.ok(!a.asked.some(([c]) => c === 'auth.join'), 'a space in the name');
    await a.s.submit({ ...form, account: '李娜.li', confirm: 'other' });
    assert.ok(!a.asked.some(([c]) => c === 'auth.join'), 'passwords differ');
    await a.s.submit({ ...form, account: '李娜.li' });
    assert.deepEqual(a.asked.find(([c]) => c === 'auth.join'), ['auth.join', '李娜.li', 'Li Na', 'long enough 1', '']);
});

test('a name from the email days signs in as typed, then the two-step code', async (t) => {
    const EN = await words();
    const a = await started(t, { 'auth.login': { pendingToken: 'p1' }, 'auth.twoFactor': { account: ACCOUNT } });
    await a.s.submit({ account: 'li@x.test', password: 'pw' });
    assert.deepEqual(a.asked.find(([c]) => c === 'auth.login'), ['auth.login', 'li@x.test', 'pw']);
    await a.s.submit({ code: '123456' });
    assert.deepEqual(a.asked.find(([c]) => c === 'auth.twoFactor'), ['auth.twoFactor', 'p1', '123456']);
    assert.ok(EN.accountName);
});

// ---------- The app's update (8, 11, 12, 17, 20) ----------

const READY = { state: 'ready', version: '1.1.12', latest: { version: '1.2.0' }, required: false, percent: 100, error: '', checkedAt: 1, waiting: '', restartAt: 0, says: null };
/** The banner over the screens, with this update */
async function banner(t, update, answers = {}) {
    const m = world(t, { 'app.info': { ...INFO, update }, ...answers });
    const { UpdateBanner } = await load('features/shell/UpdateBanner.tsx', REAL_BRIDGE);
    const s = await screen(t, m, () => React.createElement(UpdateBanner, {})).draw();
    return { ...m, s, now: async (u) => { m.tell('update', { ...update, ...u }); await s.draw(); } };
}

test('the banner says what "Restart now" waits for, takes it back with "Not now", and says when the installer did not start (8, 11)', async (t) => {
    const EN = await words();
    const a = await banner(t, READY);
    assert.deepEqual([a.s.text(), a.s.buttons()], [`${EN.updateReadyBanner('1.2.0')} ${EN.updateRestartNow} ${EN.updateLater}`, [EN.updateRestartNow, EN.updateLater]]);
    await a.s.press(EN.updateRestartNow);
    assert.deepEqual(a.asked.at(-1), ['app.installUpdate']);
    for (const waiting of ['studio', 'call', 'transfer', 'sending']) {
        await a.now({ waiting });
        assert.ok(a.s.text().includes(EN.updateWaits[waiting]) && EN.updateWaits[waiting].length > 20);
        assert.deepEqual(a.s.buttons(), [EN.updateNotNow]);
    }
    await a.s.press(EN.updateNotNow);
    assert.deepEqual(a.asked.at(-1), ['app.installUpdate', 'later']);
    await a.now({});
    assert.equal(a.s.text(), '', 'and it is quiet about this version');
    await a.now({ says: { zh: '安装程序没有启动。', en: 'The installer did not start.' } });
    assert.deepEqual([a.s.text().includes('The installer did not start.'), a.s.buttons()], [true, [EN.updateRestartNow, EN.updateLater]]);
});

test('an update that did not go in the last time is said, with a way to go on: again, or by hand from the website (D12)', async (t) => {
    const EN = await words();
    const missed = { ...READY, state: 'idle', latest: null, missed: '1.2.0' };
    const a = await banner(t, missed);
    assert.deepEqual([a.s.text().startsWith(EN.updateMissed('1.2.0')), a.s.buttons()], [true, [EN.updateTryAgain, EN.updateByHand, EN.updateLater]]);
    await a.s.press(EN.updateTryAgain);
    assert.deepEqual(a.asked.at(-1), ['app.checkUpdate'], 'nothing is here yet: fetched first');
    await a.now({ state: 'ready', latest: { version: '1.2.0' }, required: true });
    await a.s.press(EN.updateTryAgain);
    assert.deepEqual(a.asked.at(-1), ['app.installUpdate']);
    await a.s.press(EN.updateByHand);
    assert.deepEqual(a.asked.at(-1), ['app.openExternal', '/app']);
    await a.now({ state: 'ready', latest: { version: '1.2.0' }, waiting: 'call' });
    assert.deepEqual(a.s.buttons(), [EN.updateNotNow], 'asked for: what it waits for');
    await a.now({});
    await a.s.press(EN.updateLater);
    assert.equal(a.s.text(), '');
});

test('before the app restarts by itself the banner counts down, read out once; a required one cannot be put off (20)', async (t) => {
    const EN = await words();
    const start = Date.now();
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: start });
    const a = await banner(t, { ...READY, required: true, restartAt: start + 60_000 });
    const shown = () => a.s.one((el) => el.props['aria-hidden'] === 'true' && el.type === 'span');
    assert.deepEqual([a.s.words(shown()), a.s.buttons()], [EN.updateCountdown('1.2.0', 60), [EN.updateRestartNow]]);
    t.mock.timers.tick(15_000);
    await a.s.draw();
    assert.equal(a.s.words(shown()), EN.updateCountdown('1.2.0', 45));
    assert.equal(a.s.words(a.s.one((el) => el.props.role === 'alert')), EN.updateCountdown('1.2.0', 60), 'a screen reader is not told every second');
    await a.now({ required: true, restartAt: 0, waiting: 'call' });
    assert.ok(a.s.text().startsWith(`${EN.updateNeeded} ${EN.updateWaits.call}`), a.s.text());
    assert.deepEqual(a.s.buttons(), []);
});

const SETTINGS = {
    ...REAL_BRIDGE, 'app/router.ts': ROUTER, 'features/studio/handIn.ts': 'export const recoverTransfer = async () => {};', 'features/chat/Translate.tsx': `const s = { get: () => false, subscribe: () => () => {} }; export const autoTranslate = s; export const setAutoTranslate = () => {};`,
    'features/session/session.ts': `export const account = () => (${JSON.stringify(ACCOUNT)}); export const changeLang = () => {}; export const signOutAsk = async () => {};`, 'features/settings/theme.ts': 'export const theme = { get: () => "light", subscribe: () => () => {} }; export const setTheme = () => {};'
};
async function settings(t, update, answers = {}) {
    const m = world(t, { 'app.info': { ...INFO, update }, 'transfer.history': [], ...answers });
    const { SettingsPage } = await load('features/settings/SettingsPage.tsx', SETTINGS);
    const s = await screen(t, m, () => React.createElement(SettingsPage, { signedIn: true })).draw();
    return { ...m, s, now: async (u) => { m.tell('update', { ...update, ...u }); await s.draw(); }, line: () => s.words(s.one((el) => el.props['data-update-state'] !== undefined)) };
}

test('Settings says where the update stands: not this PC\'s turn, a failed safety check in words, a wait, and keeps "Go back" (12)', async (t) => {
    const EN = await words();
    const a = await settings(t, { ...READY, state: 'none', held: true, latest: { version: '1.2.0' }, previous: '1.1.11' });
    assert.equal(a.line(), EN.updateHeld('1.2.0'));
    assert.ok(a.s.text().includes(`${EN.goBackApp} (1.1.11)`));
    await a.now({ state: 'none', held: false, latest: null });
    assert.equal(a.line(), EN.upToDate);
    await a.now({ state: 'error', error: 'sha512 checksum mismatch', says: { zh: '安全检查没有通过。', en: 'The file did not pass the safety check.' } });
    assert.equal(a.line(), 'The file did not pass the safety check.');
    await a.now({ state: 'ready', waiting: 'studio' });
    assert.equal(a.line(), EN.updateWaits.studio);
    assert.ok(a.s.buttons().includes(EN.updateNotNow) && !a.s.buttons().includes(EN.restart));
    await a.s.press(EN.updateNotNow);
    assert.deepEqual(a.asked.at(-1), ['app.installUpdate', 'later']);
});

test('Settings says where downloads go, and another folder can be chosen', async (t) => {
    const EN = await words();
    const info = { ...INFO, update: null, downloadDir: '' };
    let next = 'D:\\Work';
    const a = await settings(t, null, { 'app.info': info, 'app.chooseDownloads': () => next });
    assert.ok(a.s.text().includes(`${EN.downloadDir}${EN.downloadDirNone}`) || a.s.text().includes(`${EN.downloadDir} ${EN.downloadDirNone}`), a.s.text());
    await a.s.press(EN.change);
    await a.s.draw();
    assert.ok(a.s.text().includes('D:\\Work'), a.s.text());
    // refused by this PC: said, and the folder in use stays on the screen
    next = Promise.reject({ status: 400, code: 'not-writable', message: 'x', zh: '请换一个。', en: 'Choose another one.', hint: { zh: '', en: '' } });
    await a.s.press(EN.change);
    await a.s.draw();
    assert.ok(a.s.text().includes('D:\\Work'));
});

test('Settings shows what is new in this version and in the one offered, each once, readable in light and dark (17)', async (t) => {
    const EN = await words();
    const a = await settings(t, { ...READY, notes: { zh: '旧', en: 'Fixes of this version.' }, latest: { version: '1.2.0', notes: { zh: '新', en: 'Things of the next.' } } });
    const news = () => a.s.find((el) => el.props.className === 'st-news').map((el) => a.s.words(el));
    assert.deepEqual(news(), [`${EN.whatsNew('1.2.0')} Things of the next.`, `${EN.whatsNew('1.1.12')} Fixes of this version.`]);
    await a.now({ latest: { version: '1.1.11', downgrade: true, notes: { zh: '老', en: 'Old news.' } }, notes: { zh: '旧', en: 'Fixes of this version.' } });
    assert.deepEqual(news(), [`${EN.whatsNew('1.1.12')} Fixes of this version.`]);
    await a.now({ state: 'none', latest: null, notes: null });
    assert.deepEqual(news(), []);

    // the colours it is written in, on the card (small text needs 4.5:1)
    const css = (file) => fs.readFileSync(path.join(SRC, file), 'utf8');
    const themes = css('../css/base.css');
    const colours = (block) => Object.fromEntries([...block.matchAll(/(--c-[\w-]+): (#[0-9a-f]{6})/g)].map((x) => [x[1], x[2]]));
    const light = colours(themes.slice(0, themes.indexOf('html[data-theme="dark"]')));
    const dark = { ...light, ...colours(themes.slice(themes.indexOf('html[data-theme="dark"] {'))) };
    const shine = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)).reduce((sum, x, i) => sum + x * [0.2126, 0.7152, 0.0722][i], 0);
    const contrast = (a_, b) => { const [hi, lo] = [shine(a_), shine(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
    const written = [/\.st-news p \{[^}]*?[ ;]color: var\((--[\w-]+)\)/.exec(css('features/settings/settings.css'))?.[1], /\.dk-row small \{ color: var\((--[\w-]+)\)/.exec(css('../css/desk.css'))?.[1]];
    for (const theme of [light, dark]) for (const c of written) assert.ok(contrast(theme[c], theme['--c-surface']) >= 4.5, `${c} ${theme[c]}`);
});

test('Settings has Studio update itself: it is opened for that, or the download page is, and the person is told which (4)', async (t) => {
    const EN = await words();
    let out = { version: '0.8.9', opened: true };
    const a = await settings(t, { ...READY, state: 'none', latest: null }, { 'studio.updateCheck': { current: '0.8.6', latest: { version: '0.8.9', size: 5 }, available: true }, 'studio.updateFromSite': () => out });
    const row = () => a.s.one((el) => el.props.className === 'dk-row' && a.s.words(el).startsWith(EN.studioVersion));
    row().inside.find((el) => el.type === 'button').props.onClick();
    await a.s.draw();
    assert.ok(a.s.words(row()).includes(EN.studioNew('0.8.9')));
    await a.s.press(EN.studioInstall);
    assert.deepEqual([a.fix.said, a.fix.outside], [[EN.studioOpened('0.8.9')], []]);
    out = { version: '0.8.9', page: '/app' };
    await a.s.press(EN.studioInstall);
    assert.deepEqual([a.fix.said.at(-1), a.fix.outside], [EN.studioByHand, ['/app']]);
});

// ---------- Studio's state (3) ----------

test('Studio is looked for as long as a screen shows it, however late it is installed, and at once when the window comes to the front (3)', async (t) => {
    let installed = false;
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
    const m = world(t, { 'studio.state': () => ({ installed, installing: false, running: false }), 'studio.list': { shots: [] }, 'studio.now': null });
    const { useStudio } = await load('features/studio/studio.ts', REAL_BRIDGE);
    const Shows = () => (useStudio().state?.installed ? 'Studio is here' : 'no Studio');
    const s = await screen(t, m, () => React.createElement(Shows)).draw();
    const looks = () => m.asked.filter(([c]) => c === 'studio.state').length;
    for (let i = 0; i < 6 * 20; i++) { t.mock.timers.tick(10_000); await later(); await later(); }
    assert.ok(looks() > 100, `twenty minutes later it is still looked for: ${looks()}`);
    assert.equal((await s.draw()).text(), 'no Studio');
    const before = looks();
    m.happens('focus');
    await later();
    assert.equal(looks(), before + 1, 'back from its installer');
    installed = true;
    t.mock.timers.tick(10_000);
    assert.equal((await s.draw()).text(), 'Studio is here');
    for (const end of m.ends.splice(0)) end();
    const last = looks();
    m.happens('focus');
    t.mock.timers.tick(60_000);
    await later();
    assert.equal(looks(), last, 'no screen shows it: nothing is asked');
});

// ---------- Search (19) ----------

const PEOPLE = [{ id: 'p1', name: 'Wang Wei', group: 'Team A' }, { id: 'p2', name: 'Wang Fang', group: 'Team B' }];
const CONVS = [
    { id: 'c1', type: 'direct', title: 'Wang Wei', members: [{ id: 'u1' }, { id: 'p1' }], last: { text: 'ok' } },
    { id: 'c2', type: 'group', title: 'Shots with Wang', members: [], last: { text: 'see you' } }
];
const FOUND = {
    ...REAL_BRIDGE, 'app/router.ts': ROUTER,
    'features/chat/directChat.ts': 'export const directChat = async (id) => "new-" + id;', 'features/chat/people.ts': `export const usePeopleList = () => ({ people: { people: ${JSON.stringify(PEOPLE)} } });`,
    'features/chat/store.ts': `export const useChat = (pick) => pick({ convs: ${JSON.stringify(CONVS)} });`, 'features/session/session.ts': `export const account = () => (${JSON.stringify(ACCOUNT)});`,
    'features/tasks/taskIndex.ts': 'export const allTasks = () => [{ id: "t1", code: "WANG-01", name: "Shot", file: "wang.mp4" }];', 'features/tasks/rowText.ts': 'export const filmOf = (r) => r.name;'
};

test('search lists a person once, with the chat there is with them; a listbox of options; the arrows, Enter and the mouse open (19)', async (t) => {
    const EN = await words();
    const m = world(t);
    const { SearchBox } = await load('features/shell/Search.tsx', FOUND);
    const s = await screen(t, m, () => React.createElement(SearchBox, { tasks: '/g/work' })).draw();
    assert.equal(s.text(), '');
    const type = async (q) => {
        m.happens('keydown', { key: 'k', ctrlKey: true });
        await s.draw();
        s.one((el) => el.type === 'input').props.onChange({ target: { value: q } });
        await s.draw();
    };
    await type('wang');
    const list = s.one((el) => el.props.role === 'listbox');
    const options = () => s.find((el) => el.props.role === 'option');
    assert.deepEqual(options().map((el) => s.words(el)), [
        `WANG-01 · Shot ${EN.searchTasks} · wang.mp4`, `Wang Wei ${EN.searchPeople} · Team A`, `Wang Fang ${EN.searchPeople} · Team B`, `Shots with Wang ${EN.searchChats} · see you`
    ], 'not Wang Wei as a person and as a chat');
    assert.ok(list.inside.every((el) => el.props.role === 'option'), 'nothing in the list but its options');
    assert.deepEqual(s.find((el) => el.type === 'button'), [], 'no button inside an option');
    const box = () => s.one((el) => el.type === 'input').props;
    const key = async (k) => { box().onKeyDown({ key: k, preventDefault() {} }); await s.draw(); };
    await key('ArrowDown');
    assert.deepEqual([box()['aria-activedescendant'], options().map((el) => el.props['aria-selected'])], [options()[1].props.id, [false, true, false, false]]);
    await key('Enter');
    assert.deepEqual([m.fix.went, s.text()], [['/chat/c/c1'], ''], 'the chat there is, and the box closes');
    // the list opened under a mouse that rests: Enter still takes the first hit; one that moves picks
    await type('wang');
    const mouse = async (i, x) => { options()[i].props.onMouseMove({ movementX: x, movementY: 0 }); await s.draw(); return options().findIndex((el) => el.props['aria-selected']); };
    assert.deepEqual([options()[2].props.onMouseEnter, await mouse(2, 0), await mouse(2, 3)], [undefined, 0, 2]);
    await key('Escape');
    await type('fang');
    options()[0].props.onClick();
    await s.draw();
    assert.equal(m.fix.went.at(-1), '/chat/c/new-p2');
    await type('nobody');
    assert.ok(s.text().includes(EN.searchNone));
});

test('the rail begins with a search button that names its keys; pressing it opens the search box, ready to type (19)', async (t) => {
    const EN = await words();
    const { kept: _kept, ...m } = world(t, { 'app.info': INFO, 'meet.available': false }, { shared: { path: '/g/work', nav: [], me: null, chatUnread: 0 } });
    const { ShellFrame } = await load('features/shell/Shell.tsx', {
        ...FOUND, 'shared/lib/hooks.ts': 'export const useShared = () => globalThis.__fix.shared; export const useMounted = () => () => true;',
        'features/tasks/Clocks.tsx': 'export const DeadlineNote = () => null;',
        'features/chat/store.ts': `export const useChat = (pick) => pick({ convs: ${JSON.stringify(CONVS)}, current: '', notices: false }); export const mentioned = () => {}; export const showChat = () => {};`,
        'features/notices/Bell.tsx': 'export const useBellLive = () => {}; export const useUnreadNotices = () => 0;', 'features/shell/PublicTop.tsx': 'export const SkipLink = () => null; export const TestSite = () => null;',
        'features/tasks/taskIndex.ts': 'export const allTasks = () => []; export const tasksDot = { set() {} }; export const useTasksDot = () => false;',
        'features/review/review.ts': 'export const canReview = async () => false; export const useCanReview = () => false;', 'features/team/teamNow.ts': 'export const canWatch = async () => false; export const useCanWatch = () => false;',
        'features/session/session.ts': `export const account = () => (${JSON.stringify(ACCOUNT)}); export const personOf = () => null; export const worksInGroup = () => true; export const noTeam = () => false; export const session = { get: () => ({ kind: 'online', account: account() }), subscribe: () => () => {} }; export const signOutAsk = async () => {}; export const savedView = () => ''; export const saveView = () => {}; export const viewHome = () => '/';`
    });
    const s = await screen(t, m, () => React.createElement(ShellFrame, {}, 'the screen')).draw();
    const first = s.one((el) => el.type === 'nav').inside.find((el) => el.type !== 'img');
    assert.deepEqual([first.type, s.words(first), first.props['aria-keyshortcuts']], ['button', EN.searchTitle, 'Control+K']);
    assert.match(first.props.title, /Ctrl\+K/);
    first.props.onClick();
    await s.draw();
    const box = s.one((el) => el.props.role === 'combobox').props;
    assert.deepEqual([box['aria-label'], box['data-autofocus']], [EN.searchTitle, true], 'the cursor is in the box, not on the dialog\'s close button (shared/ui/overlay.tsx)');
    assert.deepEqual(s.find((el) => el.props.role === 'option'), [], 'nothing asked yet, nothing listed');
});
