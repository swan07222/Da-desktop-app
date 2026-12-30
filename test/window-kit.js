'use strict';

// Parts of the window for tests: the real modules bundled for Node, with stand-ins for the bridge, the words, pop-ups and the live
// connection, and React's hooks played without a page. (Not a test itself: *.test.js files use it.)

const assert = require('node:assert/strict');
const path = require('path');
const esbuild = require('esbuild');
const React = require('react');
const { wait } = require('./kit');

const SRC = path.join(__dirname, '..', 'frontend', 'src');
/**
 * The window's long timers (a pause before the next try) do not keep a finished test running, as they keep no page open; and
 * all of them end with their window (win): what one test's page would still do later is not done in the next test's
 */
const PAGE_TIMERS = 'const setTimeout = (f, ms, ...a) => { const x = globalThis.setTimeout(f, ms, ...a); if (ms >= 10_000) x?.unref?.(); globalThis.__timers?.add(x); return x; };\n';
/** globalThis.__fix is the test's own world (see win): what the main process and the site answer, and what was said */
const STUBS = {
    'shared/i18n/i18n.ts': 'export const getLang = () => "en"; export const t = (k, v) => v ? k + " " + JSON.stringify(v) : k; export const setLang = () => {}; export const loadLocale = async () => {};',
    'shared/lib/bridge.ts': `export const call = (...a) => globalThis.__fix?.call(...a) ?? Promise.resolve(); export const pathOf = () => '';
        export const on = (e, f) => { (globalThis.__fix.heard[e] ||= []).push(f); globalThis.__fix.events[e] = f; return () => {}; }; export const isUnknownChannel = () => false;`,
    'shared/lib/api.ts': `export class ApiError extends Error {} export const getJson = (...a) => globalThis.__fix.getJson(...a);
        export const post = (...a) => globalThis.__fix.post(...a); export const postJson = post; export const misses = { get: () => 0, subscribe: () => () => {} };`,
    'shared/ui/overlay.tsx': `export const confirm = (...a) => globalThis.__fix.confirm(...a); export const toast = (x) => { globalThis.__fix.said.push(x); };
        toast.error = (x) => { globalThis.__fix.said.push(x); }; export const Modal = null; export const Dialog = null; export const Menu = null; export const MarkImage = null;`,
    'shared/lib/live.ts': `export const usePicture = () => ({ gone: false, lost() {}, again() {} }); export const liveSend = () => true; export const useConnected = () => true; export const useReconnect = () => {}; export const usePoll = () => {};
        export const useLive = () => {}; export const useLiveSoon = (type, f) => { globalThis.__fix.live = f; }; export const isHidden = () => false; export const onShown = () => () => {};`,
    'app/router.ts': 'export const chatIdOf = () => null; export const chatPath = (id) => "/chat/" + id; export const go = () => {}; export const setShared = () => {}; export const visit = async (...a) => { globalThis.__fix.visited.push(a); return null; }; export const wasQuiet = () => false; export const openOutside = () => {};'
};

/**
 * Modules of the window bundled for Node and run. from: esbuild's entryPoints or stdin; standIn(rel): the text that takes the
 * place of the file at rel (under src), nothing for the real one
 */
async function bundle(from, standIn, src = SRC) {
    const out = await esbuild.build({
        ...from, bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', jsx: 'automatic',
        define: { 'import.meta.env': '{"DEV":false}' }, external: ['react', 'react-dom', 'react/jsx-runtime', 'livekit-client'], loader: { '.css': 'empty' },
        plugins: [{ name: 'stand-ins', setup(b) {
            b.onLoad({ filter: /\.tsx?$/ }, (a) => {
                const text = standIn(path.relative(src, a.path).split(path.sep).join('/'));
                return text ? { contents: text, loader: 'js' } : undefined;
            });
        } }]
    });
    const mod = { exports: {} };
    // biome-ignore lint/security/noGlobalEval: the bundle just built from the window's own sources
    new Function('module', 'exports', 'require', PAGE_TIMERS + out.outputFiles[0].text)(mod, mod.exports, require);
    return mod.exports;
}

/** One module of frontend/src with what it needs; stubs: more stand-ins ({ 'features/x.ts': 'export const …' }), null: the real one */
function load(entry, stubs = {}) {
    const all = { ...STUBS, ...stubs };
    return bundle({ entryPoints: [path.join(SRC, entry)] }, (rel) => (rel !== entry ? all[rel] : ''));
}

/** A window for one test: its storage, and what the main process and the site answer. tell(event, data): an event of the main process;
 *  page: what hears the page's events, by name; globals: more of the window's own */
function win(t, o = {}, globals = {}) {
    const kept = new Map();
    const store = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, String(v)); }, removeItem: (k) => { kept.delete(k); } };
    const page = {};
    const target = { addEventListener: (e, f) => { page[e] = f; }, removeEventListener() {}, dispatchEvent() {} };
    const fix = { call: async () => null, getJson: async () => ({}), post: async () => ({}), confirm: async () => true, events: {}, heard: {}, said: [], visited: [], ...o };
    const values = {
        sessionStorage: store, localStorage: store, window: target, __fix: fix, __timers: new Set(),
        document: { ...target, hidden: false, getElementById: () => null, createElement: () => ({ remove() {}, querySelectorAll: () => [] }), body: { appendChild() {} } },
        ...globals
    };
    const keys = Object.keys(values);
    const had = keys.map((k) => Object.getOwnPropertyDescriptor(globalThis, k));
    for (const k of keys) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: values[k] });
    t.after(() => { for (const x of values.__timers) clearTimeout(x); });
    t.after(() => keys.forEach((k, i) => { if (had[i]) Object.defineProperty(globalThis, k, had[i]); else delete globalThis[k]; }));
    return { fix, kept, page, tell: (event, data) => { for (const f of fix.heard[event] || []) f(data); } };
}

/** React's hooks without a page: draw(() => aHookOrComponent()) runs it like one render, and its effects after it */
function hooks(t) {
    const slots = [];
    let at = 0;
    const slot = (make) => { const i = at++; if (!(i in slots)) slots[i] = make(); return i; };
    const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
    let after = [];
    const effect = (run, deps) => { const s = slots[slot(() => ({}))]; if (!same(s.deps, deps)) after.push(() => { s.end?.(); s.end = run(); s.deps = deps; }); };
    t.mock.method(React, 'useState', (first) => { const i = slot(() => (typeof first === 'function' ? first() : first)); return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }]; });
    t.mock.method(React, 'useRef', (v) => slots[slot(() => ({ current: v }))]);
    t.mock.method(React, 'useCallback', (f) => slots[slot(() => f)]);
    t.mock.method(React, 'useMemo', (make, deps) => { const s = slots[slot(() => ({}))]; if (!same(s.deps, deps)) { s.v = make(); s.deps = deps; } return s.v; });
    t.mock.method(React, 'useSyncExternalStore', (_sub, get) => { at++; return get(); });
    t.mock.method(React, 'useEffect', effect);
    t.mock.method(React, 'useLayoutEffect', effect);
    return (render) => { at = 0; after = []; const out = render(); for (const f of after) f(); return out; };
}

/**
 * A screen without a browser: a component with everything in it, React's hooks played here, plain elements for its refs, its
 * effects run after drawing. now() draws again when something changed; all('.class' | 'tag'), words(), named(words), press(words)
 */
let stage = null; // whose turn it is: a test can have more than one screen
function screen(t, make) {
    const live = new Map();
    const given = new Map();
    const nodes = new Map();
    const focused = [];
    let part, seen, refs, effects, tree, changed = true;
    const slot = (first) => (part.slots[part.at] ??= first()) && part.slots[part.at++];
    const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
    const effect = (run, deps) => { const s = slot(() => ({})); if (!same(s.deps, deps)) effects.push(() => { s.end?.(); s.end = run(); s.deps = deps; }); };
    const made = (first, deps) => { const s = slot(() => ({})); if (!same(s.deps, deps)) Object.assign(s, { v: first(), deps }); return s.v; };
    const play = {
        useState(first) {
            const s = slot(() => ({ v: typeof first === 'function' ? first() : first }));
            return [s.v, s.set ??= (next) => { const v = typeof next === 'function' ? next(s.v) : next; if (!Object.is(v, s.v)) { s.v = v; changed = true; } }];
        },
        useRef: (v) => slot(() => ({ current: v })), useMemo: made, useCallback: (f, deps) => made(() => f, deps), useEffect: effect, useLayoutEffect: effect,
        useSyncExternalStore(sub, get) { const s = slot(() => ({})); s.end ??= sub(() => { changed = true; }); return get(); },
        useContext: (c) => (given.has(c) ? given.get(c) : c._currentValue)
    };
    for (const name of Object.keys(play)) t.mock.method(React, name, (...a) => stage[name](...a));
    const box = (el) => ({
        style: {}, scrollTop: 0, scrollHeight: 0, clientHeight: 0, value: el.props.value || '', focus: () => focused.push(el.props.className || el.type), select() {}, contains: () => false, closest: () => null,
        querySelector: () => null, querySelectorAll: () => [], getBoundingClientRect: () => ({ top: 0, bottom: 0 }), addEventListener() {}, removeEventListener() {}, scrollIntoView() {}, setSelectionRange() {}
    });
    const grow = (node, key) => {
        if (node === null || node === undefined || typeof node === 'boolean') return [];
        if (typeof node !== 'object') return [String(node)];
        if (Array.isArray(node)) return node.flatMap((x, i) => grow(x, `${key}.${x?.key ?? i}`));
        const { props } = node;
        const type = node.type?.$$typeof === Symbol.for('react.memo') ? node.type.type : node.type;
        if (type === React.Fragment) return grow(props.children, `${key}f`);
        if (typeof type === 'string') {
            const el = { type, props, kids: grow(props.children, `${key}/${type}`) };
            if (props.ref) refs.push([key, el]);
            return [el];
        }
        if (typeof type !== 'function') { // a context's provider
            const had = [given.has(type), given.get(type)];
            given.set(type, props.value);
            const out = grow(props.children, `${key}c`);
            if (had[0]) given.set(type, had[1]); else given.delete(type);
            return out;
        }
        const id = `${key}:${type.name}`;
        if (live.get(id)?.type !== type) live.set(id, { type, slots: [] });
        seen.add(id);
        const outer = part;
        part = live.get(id);
        part.at = 0;
        const out = type.prototype?.isReactComponent ? new type(props).render() : type(props);
        part = outer;
        return grow(out, id);
    };
    const leave = (id) => { for (const s of live.get(id).slots) if (typeof s?.end === 'function') s.end(); live.delete(id); };
    const text = (x = tree) => (Array.isArray(x) ? x.map(text).join('') : typeof x === 'string' ? x : text(x.kids));
    const ui = {
        focused,
        now() {
            stage = play;
            for (let n = 0; changed && n < 50; n++) {
                [changed, seen, refs, effects] = [false, new Set(), [], []];
                tree = grow(make(), '');
                for (const [key, el] of refs) {
                    const had = nodes.get(key);
                    if (!had) nodes.set(key, box(el));
                    if (typeof el.props.ref !== 'function') el.props.ref.current = nodes.get(key); else if (!had) el.props.ref(nodes.get(key));
                }
                for (const id of live.keys()) if (!seen.has(id)) leave(id);
                for (const run of effects) run();
            }
            return ui;
        },
        /** After what was asked meanwhile was answered */
        async later(ms = 10) { await wait(ms); return ui.now(); },
        all(what, from = tree, out = []) {
            for (const x of from) {
                if (typeof x === 'string') continue;
                if (typeof what === 'function' ? what(x) : what[0] === '.' ? String(x.props.className || '').split(' ').includes(what.slice(1)) : x.type === what) out.push(x);
                ui.all(what, x.kids, out);
            }
            return out;
        },
        words: text,
        /** Gone from the page (what goes on when a part goes needs the window: call it before the test ends) */
        close() { for (const id of [...live.keys()]) leave(id); },
        named: (name) => ui.all((x) => (x.type === 'button' || x.type === 'a') && (x.props['aria-label'] ?? text(x)) === name)[0],
        /** clicks: which click of a double click it is */
        press(name, clicks = 1) {
            const el = typeof name === 'string' ? ui.named(name) : name;
            assert.ok(el, `no button "${name}" in: ${text()}`);
            el.props.onClick({ preventDefault() {}, stopPropagation() {}, currentTarget: {}, target: {}, detail: clicks });
            return ui.now();
        }
    };
    t.after(ui.close);
    return ui.now();
}

/** Every element of a drawn tree that pick takes (components are not run: their props are there to look at) */
function elements(node, pick, out = []) {
    if (Array.isArray(node)) { for (const x of node) elements(x, pick, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (pick(node)) out.push(node);
    elements(node.props?.children, pick, out);
    return out;
}

module.exports = { PAGE_TIMERS, SRC, wait, bundle, load, win, hooks, screen, elements };
