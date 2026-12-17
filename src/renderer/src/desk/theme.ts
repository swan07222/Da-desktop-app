// Light, dark or as Windows is set: the website's own dark theme (base.css html[data-theme="dark"]), chosen in Settings
import { createStore } from '../core/store';

export type Theme = 'system' | 'light' | 'dark';
const KEY = 'm3d.theme';
const read = (): Theme => { try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'system'; } catch { return 'system'; } };
export const theme = createStore<Theme>(read());
const dark = matchMedia('(prefers-color-scheme: dark)');

function apply() {
    const v = theme.get();
    document.documentElement.dataset.theme = v === 'system' ? (dark.matches ? 'dark' : 'light') : v;
}

export function setTheme(v: Theme) {
    try { localStorage.setItem(KEY, v); } catch { /* private */ }
    theme.set(v);
    apply();
}

/** Once at start: the chosen theme, and Windows' own when it changes */
export function startTheme() {
    apply();
    dark.addEventListener('change', apply);
}
