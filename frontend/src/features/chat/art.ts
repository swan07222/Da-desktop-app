// The chat's icons and GIFs: the list the picker shows, and which icons move when sent alone. The site has them (/static/chat-art, as
// on the website and in the phone app), so new ones need no new version of the app
import { getJson } from '../../shared/lib/api';
import { createStore } from '../../shared/lib/store';
import { onReset } from './state';

export type Gif = { id: string; zh: string; en: string };
/** v: of the pictures (their ?v=); an icon: [itself, its name in Chinese, in English]; moving: codes (codeOf) */
export type Art = { v: string; groups: { zh: string; en: string; icons: [string, string, string][] }[]; moving: string[]; gifs: Gif[] };

export const art = createStore<{ pack: Art | null; failed: boolean }>({ pack: null, failed: false });
let asked: Promise<void> | null = null;
/** Read once; a failed read is asked again by the next caller */
export function loadArt() {
    if (asked) return asked;
    const mine: Promise<void> = getJson<Art>('/static/chat-art/pack.json').then(
        (pack) => { if (asked === mine) art.set({ pack, failed: false }); },
        () => { if (asked === mine) { asked = null; art.set({ pack: null, failed: true }); } }
    );
    asked = mine;
    return mine;
}
// (the next sign-in can be at another site)
onReset(() => { asked = null; art.set({ pack: null, failed: false }); });

/** What a picture of an icon is named by: its characters in hex, without the sign that only says "in colour" */
export const codeOf = (icon: string) => [...icon].filter((c) => c !== '\ufe0f').map((c) => c.codePointAt(0)!.toString(16)).join('_');
export const iconSrc = (code: string, v: string) => `/static/chat-art/e/${code}.webp?v=${v}`;
export const gifSrc = (id: string, v: string) => `/static/chat-art/g/${id}.gif?v=${v}`;
/** Less motion was asked for in Windows' settings */
export const isStill = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

const PART = '\\p{Extended_Pictographic}(?:\\ufe0f|\\p{Emoji_Modifier})?';
const ONE = new RegExp(`^(?:\\p{Regional_Indicator}{2}|[#*0-9]\\ufe0f?\\u20e3|${PART}(?:\\u200d${PART})*)$`, 'u');
// (© and ™ are icons only when they say so)
const COLOUR = /\p{Emoji_Presentation}|\ufe0f|\u20e3/u;
/** The words are one icon and nothing else: shown large, without a bubble */
export function isOneIcon(text: string) {
    const s = text.trim();
    return s.length > 0 && s.length <= 32 && ONE.test(s) && COLOUR.test(s);
}
export const isGif = (name: string) => /\.gif$/i.test(name);

const KEEP = 24;
const KEY = 'm3d.chat.icons';
/** The icons picked last on this PC, newest first */
export function recentIcons(): string[] {
    try { const x: unknown = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(x) ? x.filter((i): i is string => typeof i === 'string').slice(0, KEEP) : []; } catch { return []; }
}
export function keepIcon(icon: string) {
    try { localStorage.setItem(KEY, JSON.stringify([icon, ...recentIcons().filter((x) => x !== icon)].slice(0, KEEP))); } catch { /* a full or closed storage: no recent ones */ }
}
