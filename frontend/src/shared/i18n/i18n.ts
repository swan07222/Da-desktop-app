/**
 * Site text. Code holds only keys, the words live in ./locales/<lang>.json.
 *   t('page.dispatch.title')                    → "Projects"
 *   t('common.n_shots', { n: 3 })               → "{n, plural, one {# shot} other {# shots}}" → "3 shots"
 * Formats: {name}, {x, plural, one {..} other {..}} (# = the number), {x, select, a {..} other {..}}.
 */
export type Lang = 'zh' | 'en';
type Dict = Record<string, string>;
type Vars = Record<string, unknown>;

let lang: Lang = 'zh';
let dict: Dict = {};
const loaded: Partial<Record<Lang, Dict>> = {};
export const getLang = () => lang;
/** Switch language; its words must be loaded first (loadLocale). */
export function setLang(next: Lang) {
    lang = next;
    dict = loaded[next] || {};
    document.documentElement.lang = next === 'en' ? 'en' : 'zh-CN';
}

/** A locale file: sections nested by key part ({ page: { dispatch: { title: '…' } } }). */
type Tree = { [part: string]: string | Tree };
const files = import.meta.glob<Tree>('./locales/*.json', { import: 'default' });
/**
 * The words of one page (page.<name>.*) when only that page uses them: ./locales/page/<lang>/<name>.json, loaded with the page
 * instead of with every page. Sections that other files use as well stay in <lang>.json (i18n.test.ts checks which).
 */
const pageFiles = import.meta.glob<Tree>('./locales/page/*/*.json', { import: 'default' });

/** { page: { dispatch: { title } } } → { 'page.dispatch.title': … }, so lookups stay one step. */
function flatten(tree: Tree, prefix = '', out: Dict = {}): Dict {
    for (const [part, value] of Object.entries(tree)) {
        const key = prefix ? `${prefix}.${part}` : part;
        if (typeof value === 'string') out[key] = value;
        else flatten(value, key, out);
    }
    return out;
}

const pagesIn: Partial<Record<Lang, Set<string>>> = {};
const pageFile = (next: Lang, page: string) => `./locales/page/${next}/${page}.json`;

/**
 * Fetch the words for one language (once); call before setLang. page: also that page's own words (the app passes the page it
 * shows); none: every page's (tests).
 */
export async function loadLocale(next: Lang, page?: string) {
    const done = (pagesIn[next] ??= new Set());
    const names = (page === undefined
        ? Object.keys(pageFiles).filter((f) => f.startsWith(`./locales/page/${next}/`)).map((f) => f.slice(f.lastIndexOf('/') + 1, -'.json'.length))
        : [page]).filter((p) => !done.has(p));
    // the page's words come at the same time as the rest, not after
    const [core, ...parts] = await Promise.all([
        loaded[next] ? null : (files[`./locales/${next}.json`]?.() ?? Promise.resolve({})),
        ...names.map((p) => pageFiles[pageFile(next, p)]?.() ?? Promise.resolve(null))
    ]);
    const words = (loaded[next] ??= flatten(core || {}));
    names.forEach((p, i) => { if (parts[i]) flatten(parts[i], `page.${p}`, words); done.add(p); });
    // the language shown: the words added are looked up at once
    if (next === lang) dict = words;
}

/**
 * For scripts/smoke.js (read through DevTools): how many words of the language shown are loaded, and one of them. Only counts:
 * nothing here changes the window, and it holds no personal data.
 */
(globalThis as { __ybtiankeWords?: () => { lang: Lang; count: number; probe: string } }).__ybtiankeWords = () =>
    ({ lang, count: Object.keys(dict).length, probe: t('chat.dialogs.searchTeamsOrNames') });

/** In development a key the locale files lack is said once in the console (review item 141). */
const warned = new Set<string>();
function warnMissing(key: string) {
    if (warned.has(key) || !Object.keys(dict).length) return;
    warned.add(key);
    console.warn(`i18n: no words for "${key}" in ${lang}`);
}

/** The text for a key in the current language (the key itself if it is missing, so gaps are easy to spot). */
export function t(key: string, vars?: Vars): string {
    const raw = dict[key];
    if (raw === undefined) { if (import.meta.env.DEV && import.meta.env.MODE !== 'test') warnMissing(key); return key; }
    return vars || raw.includes('{') ? format(raw, vars || {}) : raw;
}

// ---- message format ----

/** Index of the brace that closes the one at `open`. */
function closing(s: string, open: number) {
    let depth = 0;
    for (let i = open; i < s.length; i++) {
        if (s[i] === '{') depth++;
        else if (s[i] === '}' && --depth === 0) return i;
    }
    return -1;
}

/** "one {a} other {b}" → { one: 'a', other: 'b' } */
function options(body: string) {
    const out: Record<string, string> = {};
    let i = 0;
    while (i < body.length) {
        const open = body.indexOf('{', i);
        if (open < 0) break;
        const name = body.slice(i, open).trim();
        const end = closing(body, open);
        if (end < 0) break;
        out[name] = body.slice(open + 1, end);
        i = end + 1;
    }
    return out;
}

export function format(s: string, vars: Vars): string {
    let out = '';
    let i = 0;
    while (i < s.length) {
        const open = s.indexOf('{', i);
        if (open < 0) { out += s.slice(i); break; }
        out += s.slice(i, open);
        const end = closing(s, open);
        if (end < 0) { out += s.slice(open); break; }
        const inner = s.slice(open + 1, end);
        const m = /^\s*(\w+)\s*(?:,\s*(plural|select)\s*,([\s\S]*))?$/.exec(inner);
        if (!m || !(m[1] in vars)) out += `{${inner}}`; // not ours: keep as written
        else if (!m[2]) out += String(vars[m[1]] ?? '');
        else {
            const v = vars[m[1]];
            const opts = options(m[3]);
            let pickd: string | undefined;
            if (m[2] === 'plural') {
                const n = Number(v);
                pickd = (opts[`=${n}`] ?? (n === 1 ? opts.one : undefined) ?? opts.other ?? '').replace(/#/g, String(n));
            } else pickd = opts[String(v)] ?? opts.other ?? '';
            out += format(pickd, vars);
        }
        i = end + 1;
    }
    return out;
}
