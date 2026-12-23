import { call } from '../../shared/lib/bridge';
import { me, set, state } from './state';

/** Pinned conversations: kept in this browser, per account */
const pinKey = () => `m3d.chat.pins.${me}`;

export function savedPins(): string[] {
    try { const v = JSON.parse(localStorage.getItem(pinKey()) || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
}

export function togglePin(id: string) {
    const on = !state().pins.includes(id);
    const pins = on ? [id, ...state().pins] : state().pins.filter((x) => x !== id);
    set({ pins });
    // the main process keeps the pins too (its list comes pinned first, also when the site is out of reach)
    void call('chat.pin', id, on).catch(() => {});
    try { localStorage.setItem(pinKey(), JSON.stringify(pins)); } catch { /* private window */ }
}
