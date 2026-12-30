'use strict';

// Parts of the window for tests: the real modules bundled for Node, with stand-ins for the bridge, the words, pop-ups and the live
// connection, and React's hooks played without a page. (Not a test itself: *.test.js files use it.)

const path = require('path');
const esbuild = require('esbuild');
const React = require('react');
const { wait } = require('./kit');

const SRC = path.join(__dirname, '..', 'frontend', 'src');
/** The window's long timers (a pause before the next try) do not keep a finished test running, as they keep no page open */
const PAGE_TIMERS = 'const setTimeout = (f, ms, ...a) => { const x = globalThis.setTimeout(f, ms, ...a); if (ms >= 10_000) x?.unref?.(); return x; };\n';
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
        sessionStorage: store, localStorage: store, window: target, __fix: fix,
        document: { ...target, hidden: false, getElementById: () => null, createElement: () => ({ remove() {}, querySelectorAll: () => [] }), body: { appendChild() {} } },
        ...globals
    };
    const keys = Object.keys(values);
    const had = keys.map((k) => Object.getOwnPropertyDescriptor(globalThis, k));
    for (const k of keys) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: values[k] });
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

/** Every element of a drawn tree that pick takes (components are not run: their props are there to look at) */
function elements(node, pick, out = []) {
    if (Array.isArray(node)) { for (const x of node) elements(x, pick, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (pick(node)) out.push(node);
    elements(node.props?.children, pick, out);
    return out;
}

module.exports = { PAGE_TIMERS, SRC, wait, bundle, load, win, hooks, elements };
