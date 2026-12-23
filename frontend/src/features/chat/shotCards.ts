import { getJson } from '../../shared/lib/api';
import { generation, onReset, set, state } from './state';
import type { Shot } from './types';

/** Shot cards: asked for in batches, kept for the tab */
const wantIds = new Set<string>();
const wantCodes = new Map<string, Set<string>>(); // conv → codes
let shotTimer: ReturnType<typeof setTimeout> | undefined;

export function wantShots(conv: string, ids: string[], codes: string[]) {
    for (const id of ids) if (!(id in state().shots)) wantIds.add(id);
    const known = state().codes[conv] || {};
    for (const c of codes) {
        const code = c.toUpperCase();
        if (code in known) continue;
        if (!wantCodes.has(conv)) wantCodes.set(conv, new Set());
        wantCodes.get(conv)!.add(code);
    }
    if (!wantIds.size && !wantCodes.size) return;
    clearTimeout(shotTimer);
    shotTimer = setTimeout(() => void fetchShots(), 150);
}

async function fetchShots() {
    const started = generation;
    const ids = [...wantIds].slice(0, 20);
    ids.forEach((id) => wantIds.delete(id));
    const jobs: Promise<void>[] = [];
    if (ids.length) {
        jobs.push(getJson<{ shots: Shot[] }>(`/chat/api/shots?ids=${ids.map(encodeURIComponent).join(',')}`).then((d) => {
            if (started !== generation) return;
            const shots = { ...state().shots };
            for (const id of ids) shots[id] = null;
            for (const s of d.shots) shots[s.id] = s;
            set({ shots });
        }, () => {}));
    }
    for (const [convId, set1] of wantCodes) {
        const codes = [...set1].slice(0, 20);
        codes.forEach((c) => set1.delete(c));
        if (!set1.size) wantCodes.delete(convId);
        if (!codes.length) continue;
        jobs.push(getJson<{ shots: Shot[] }>(`/chat/api/shots?codes=${codes.join(',')}&conversation=${encodeURIComponent(convId)}`).then((d) => {
            if (started !== generation) return;
            const found: Record<string, Shot | null> = { ...(state().codes[convId] || {}) };
            for (const c of codes) found[c] = null;
            // the same code in several projects: the first (newest project, or this channel's project) is the one meant
            for (const s of d.shots) if (!found[s.code.toUpperCase()]) found[s.code.toUpperCase()] = s;
            const shots = { ...state().shots };
            for (const s of d.shots) shots[s.id] = s;
            set({ codes: { ...state().codes, [convId]: found }, shots });
        }, () => {}));
    }
    await Promise.all(jobs);
    if (started !== generation) return;
    if (wantIds.size || wantCodes.size) shotTimer = setTimeout(() => void fetchShots(), 50);
}

export const SHOT_CODE = /\b(T\d{3,4})\b/g;

onReset(() => {
    clearTimeout(shotTimer);
    wantIds.clear();
    wantCodes.clear();
});
