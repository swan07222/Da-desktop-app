// Light, dark or as Windows is set: the website's own dark theme (base.css html[data-theme="dark"]), chosen in Settings
import { createStore } from '../../shared/lib/store';

export type Theme = 'system' | 'light' | 'dark';
const KEY = 'm3d.theme';
const read = (): Theme => { try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'system'; } catch { return 'system'; } };
export const theme = createStore<Theme>(read());
const dark = matchMedia('(prefers-color-scheme: dark)');

function apply() {
    const v = theme.get();
    document.documentElement.dataset.theme = v === 'system' ? (dark.matches ? 'dark' : 'light') : v;
}

/** The main process keeps the choice too (window colour at start, native title bar) */
const tell = (v: Theme) => { void window.m3d?.invoke('app.setTheme', v).catch(() => {}); };

export function setTheme(v: Theme) {
    try { localStorage.setItem(KEY, v); } catch { /* private */ }
    theme.set(v);
    apply();
    tell(v);
}

/** Once at start: the chosen theme, and Windows' own when it changes */
export function startTheme() {
    apply();
    tell(theme.get());
    dark.addEventListener('change', apply);
}
