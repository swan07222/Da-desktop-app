'use strict';

// Three files of the main process as they behave today: whether the site is reached (backend/app/connection.js), the tray's menu
// window (backend/app/traymenu.js) and the Start menu entry (backend/app/startmenu.js). Electron is a stand-in.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createConnection } = require('../backend/app/connection');
const { keepStartMenuEntry } = require('../backend/app/startmenu');

const tick = () => new Promise((r) => { setImmediate(r); });

// ---------- Is the site reached ----------

/** me(): what GET /api/v1/auth/me does */
function connection({ me = async () => ({}), signedIn = () => true } = {}) {
    const told = [];
    const logged = [];
    const asked = [];
    let poked = 0;
    const c = createConnection({
        api: { signedIn, get: async (p, o) => { asked.push([p, o]); return me(); } }, live: { poke: () => { poked += 1; } },
        onChange: (online, words) => told.push([online, words]), log: (text) => logged.push(text)
    });
    return { c, told, logged, asked, poked: () => poked };
}

test('connection: the window is told once when the site is away, and again only when the words that help change', () => {
    const { c, told } = connection();
    assert.deepEqual([c.online(), c.words()], [true, null]);
    c.setOnline(true);
    assert.deepEqual(told, [], 'nothing changed');
    c.setOnline(false);
    c.setOnline(false);
    const clock = { zh: '时钟', en: 'The clock is wrong', code: 'network' };
    c.setOnline(false, clock);
    c.setOnline(false, clock);
    c.setOnline(false, { en: 'only one language' });
    c.setOnline(true, clock);
    assert.deepEqual(told, [[false, null], [false, { zh: '时钟', en: 'The clock is wrong' }], [false, null], [true, null]]);
    assert.deepEqual([c.online(), c.words()], [true, null]);
});

test('connection: away, the site is looked for every 30 s, after four tries every 2 min, and the live socket is woken once it is back', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let away = true;
    const { c, told, asked, poked } = connection({ me: async () => { if (away) throw Object.assign(new Error('x'), { status: 0 }); return {}; } });
    c.setOnline(false);
    t.mock.timers.tick(29_999);
    assert.equal(asked.length, 0);
    t.mock.timers.tick(1);
    await tick();
    assert.deepEqual(asked, [['/api/v1/auth/me', { timeoutMs: 10_000 }]]);
    for (let n = 2; n <= 4; n++) { t.mock.timers.tick(30_000); await tick(); assert.equal(asked.length, n); }
    t.mock.timers.tick(119_999);
    await tick();
    assert.equal(asked.length, 4, 'less often now');
    away = false;
    t.mock.timers.tick(1);
    await tick();
    assert.deepEqual([asked.length, c.online(), poked(), told.length], [5, true, 1, 2]);
    t.mock.timers.tick(600_000);
    await tick();
    assert.equal(asked.length, 5, 'looked for no more');
});

test('connection: a refusal is an answer too; signed out nothing is asked', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const refused = connection({ me: async () => { throw Object.assign(new Error('x'), { status: 503 }); } });
    refused.c.setOnline(false);
    t.mock.timers.tick(30_000);
    await tick();
    assert.deepEqual([refused.c.online(), refused.poked()], [true, 0]);
    const out = connection({ signedIn: () => false });
    out.c.setOnline(false);
    t.mock.timers.tick(600_000);
    await tick();
    assert.deepEqual([out.asked.length, out.c.online()], [0, false]);
});

test('connection: the same trouble is written to the log once an hour, with what really went wrong', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000_000 });
    const { c, logged } = connection();
    const err = (code, message) => Object.assign(new Error('fetch failed'), { cause: Object.assign(new Error(message), { code }) });
    c.trouble(err('ECONNREFUSED', 'connect refused'));
    c.trouble(err('ECONNREFUSED', 'connect refused'));
    assert.equal(logged.length, 1);
    assert.match(logged[0], /^the site could not be reached \(.*ECONNREFUSED.*\): connect refused$/);
    c.trouble(err('ENOTFOUND', 'no such host'));
    assert.equal(logged.length, 2, 'another trouble');
    t.mock.timers.tick(60 * 60e3);
    c.trouble(err('ENOTFOUND', 'no such host'));
    assert.equal(logged.length, 3, 'still there an hour later');
});

// ---------- The tray's menu ----------

/** at: the pointer; area: the screen's work area; dark: Windows' theme */
function trayMenu(items, { at = { x: 1900, y: 1060 }, area = { x: 0, y: 0, width: 1920, height: 1040 }, dark = false } = {}) {
    const made = [];
    class BrowserWindow extends EventEmitter {
        constructor(o) {
            super();
            this.o = o;
            this.bounds = { x: o.x, y: o.y, width: o.width, height: o.height };
            this.urls = [];
            this.gone = false;
            this.shown = 0;
            this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: (f) => { this.opens = f; } });
            made.push(this);
        }
        setMenu(m) { this.menu = m; }
        loadURL(u) { this.urls.push(u); }
        isDestroyed() { return this.gone; }
        destroy() { this.gone = true; }
        show() { this.shown += 1; }
        focus() {}
        getBounds() { return this.bounds; }
        setBounds(b) { this.bounds = b; }
        html() { return decodeURIComponent(this.urls.at(-1).replace('data:text/html;charset=utf-8,', '')); }
        press(url) { let stopped = false; this.webContents.emit('will-navigate', { preventDefault: () => { stopped = true; } }, url); return stopped; }
    }
    const electron = { BrowserWindow, nativeTheme: { shouldUseDarkColors: dark }, screen: { getCursorScreenPoint: () => at, getDisplayNearestPoint: () => ({ workArea: area }) } };
    const file = require.resolve('../backend/app/traymenu');
    const load = Module._load;
    delete require.cache[file];
    Module._load = function (name, ...rest) { return name === 'electron' ? electron : load.call(this, name, ...rest); };
    try { return { menu: require(file).createTrayMenu({ items }), made }; } finally { Module._load = load; }
}

test('tray menu: its items as links, their words escaped, inside the screen, in a window with no script', () => {
    const { menu, made } = trayMenu(() => [{ label: 'Open <b>"x"</b> & more' }, { type: 'separator' }, { label: 'Start', checked: true }, { label: 'Off', checked: false, muted: true }]);
    assert.equal(menu.isOpen(), false);
    menu.open();
    const [w] = made;
    assert.equal(menu.isOpen(), true);
    assert.deepEqual(w.bounds, { x: 1920 - 248, y: 1040 - 123, width: 248, height: 123 }, 'three rows, a line and the edge');
    const { webPreferences } = w.o;
    assert.deepEqual([webPreferences.javascript, webPreferences.sandbox, webPreferences.nodeIntegration, webPreferences.contextIsolation], [false, true, false, true]);
    assert.deepEqual(w.opens(), { action: 'deny' });
    const html = w.html();
    assert.match(html, /default-src 'none'; style-src 'unsafe-inline'/);
    assert.match(html, /<a href="ybtray:0" class=""><span>Open &lt;b&gt;&quot;x&quot;&lt;\/b&gt; &amp; more<\/span><\/a><hr>/);
    assert.match(html, /<a href="ybtray:2" class=""><span>Start<\/span><b>✓<\/b><\/a><a href="ybtray:3" class="muted"><span>Off<\/span><b><\/b><\/a>/);
    assert.match(html, /background:#ffffff/);
    assert.equal(w.shown, 0);
    w.emit('ready-to-show');
    assert.equal(w.shown, 1);
});

test('tray menu: dark like Windows, and under the pointer when there is no room above it', () => {
    const { menu, made } = trayMenu(() => [{ label: 'One' }], { at: { x: 500, y: 10 }, dark: true });
    menu.open();
    assert.deepEqual(made[0].bounds, { x: 500 - 124, y: 10, width: 248, height: 46 });
    assert.equal(made[0].o.backgroundColor, '#2b2b2b');
    assert.match(made[0].html(), /background:#2b2b2b/);
});

test('tray menu: a press closes it and runs that item; any other address, Escape and a click elsewhere only close it', () => {
    const did = [];
    const { menu, made } = trayMenu(() => [{ label: 'One', click: () => did.push([1, menu.isOpen()]) }, { type: 'separator' }]);
    menu.open();
    assert.equal(made[0].press('ybtray:0'), true, 'the menu itself goes nowhere');
    assert.deepEqual([did, menu.isOpen(), made[0].gone], [[[1, false]], false, true]);
    for (const url of ['ybtray:1', 'ybtray:7', 'https://example.test/']) {
        menu.open();
        assert.equal(made.at(-1).press(url), true, url);
        assert.equal(menu.isOpen(), false, url);
    }
    menu.open();
    made.at(-1).webContents.emit('before-input-event', {}, { type: 'keyDown', key: 'a' });
    assert.equal(menu.isOpen(), true);
    made.at(-1).webContents.emit('before-input-event', {}, { type: 'keyDown', key: 'Escape' });
    assert.equal(menu.isOpen(), false);
    menu.open();
    made.at(-1).emit('blur');
    assert.equal(menu.isOpen(), false);
    assert.equal(did.length, 1);
});

test('tray menu: opened again there is one window; new words are drawn in place, its bottom edge where it was', () => {
    let list = [{ label: 'One' }];
    const { menu, made } = trayMenu(() => list);
    menu.refresh();
    assert.equal(made.length, 0, 'not open: nothing to draw');
    menu.open();
    menu.open();
    assert.deepEqual([made.length, made[0].gone, made[1].gone], [2, true, false]);
    made[0].emit('blur');
    made[0].emit('ready-to-show');
    assert.deepEqual([menu.isOpen(), made[0].shown], [true, 0], 'the old window says nothing any more');
    const before = made[1].bounds;
    list = [{ label: 'One' }, { label: 'Two' }];
    menu.refresh();
    const now = made[1].bounds;
    assert.deepEqual([now.x, now.y + now.height, now.height], [before.x, before.y + before.height, before.height + 34]);
    assert.match(made[1].html(), /Two/);
});

// ---------- The Start menu entry ----------

const EXE = path.resolve('C:/Programs/Ybtianke/Ybtianke.exe');
/** links: what is there, by name → { target, appUserModelId } (null: it cannot be read) */
function startMenu(t, links = {}) {
    const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d-start-'));
    t.after(() => fs.rmSync(appData, { recursive: true, force: true }));
    const dir = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    if (Object.keys(links).length) fs.mkdirSync(dir, { recursive: true });
    for (const name of Object.keys(links)) fs.writeFileSync(path.join(dir, `${name}.lnk`), '');
    const wrote = [];
    const logged = [];
    const shell = {
        readShortcutLink: (p) => { const l = links[path.basename(p, '.lnk')]; if (!l) throw new Error('unreadable'); return l; },
        writeShortcutLink: (p, how, o) => { wrote.push([path.basename(p), how, o]); fs.writeFileSync(p, ''); return true; }
    };
    const keep = (o = {}) => keepStartMenuEntry({ shell, appData, exe: EXE, id: 'the.id', log: (k, e) => logged.push([k, e.message]), ...o });
    return { keep, wrote, logged, there: () => fs.readdirSync(dir).sort() };
}

test('Start menu: the entry is made with the app\'s ID, and left alone when it is right', (t) => {
    const fresh = startMenu(t);
    assert.equal(fresh.keep(), true);
    assert.deepEqual(fresh.wrote, [['Ybtianke.lnk', 'create', { target: EXE, cwd: path.dirname(EXE), icon: EXE, iconIndex: 0, appUserModelId: 'the.id', description: 'Ybtianke' }]]);
    const right = startMenu(t, { Ybtianke: { target: EXE.toUpperCase(), appUserModelId: 'the.id' } });
    assert.equal(right.keep(), true);
    assert.deepEqual(right.wrote, []);
});

test('Start menu: an entry of another program or ID, or one that cannot be read, is replaced', (t) => {
    for (const link of [{ target: EXE, appUserModelId: 'other' }, { target: 'C:\\x\\other.exe', appUserModelId: 'the.id' }, null]) {
        const s = startMenu(t, { Ybtianke: link });
        assert.equal(s.keep(), true);
        assert.deepEqual(s.wrote.map(([name, how]) => [name, how]), [['Ybtianke.lnk', 'replace']]);
    }
});

test('Start menu: the old name\'s entry goes when it is this app\'s, and stays when it is another program\'s or unreadable', (t) => {
    const own = { target: EXE, appUserModelId: 'the.id' };
    const left = (old) => { const s = startMenu(t, { Ybtianke: own, Model3D: old }); assert.equal(s.keep(), true); return s.there(); };
    assert.deepEqual(left({ target: EXE }), ['Ybtianke.lnk']);
    assert.deepEqual(left({ target: 'D:\\old\\Model3D.exe' }), ['Ybtianke.lnk']);
    assert.deepEqual(left({ target: 'D:\\tools\\viewer.exe' }), ['Model3D.lnk', 'Ybtianke.lnk']);
    assert.deepEqual(left(null), ['Model3D.lnk', 'Ybtianke.lnk']);
});

test('Start menu: a failure is written to the log and stops nothing', (t) => {
    const s = startMenu(t);
    const shell = { writeShortcutLink: () => { throw new Error('denied'); } };
    assert.equal(s.keep({ shell }), false);
    assert.deepEqual(s.logged, [['startmenu', 'denied']]);
    assert.equal(s.keep({ shell, log: undefined }), false);
});
