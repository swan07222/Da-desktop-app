// Meeting rooms as the window holds them, and the plain rules about them (split from MeetPage.tsx, review item 176; tested in
// test/window.test.js)
import type { CallView, LobbyPerson } from './callTypes';

export type History = { id: string; startedAt: string; endedAt: string; minutes: number; people: number; notes: number };
export type Room = {
    id: string; code: string; title: string; createdAt: string; mine: boolean; allowedIn: boolean;
    createdBy: LobbyPerson; invited: LobbyPerson[]; cohosts: string[]; amCohost: boolean;
    history: History[];
    live: { people: number; locked: boolean } | null;
    me: string; call: CallView | null;
};

/**
 * Listed: my own rooms always (a reusable room stays after its meetings end, shown as not running), others' rooms not held
 * yet or with a meeting going on with people in it. Someone else's meeting that has ended, with nobody in it, is not shown.
 */
export function shown(r: Pick<Room, 'live' | 'history' | 'mine'>): boolean {
    if (r.mine) return true;
    const s = roomState(r);
    return s.kind === 'never' || (s.kind === 'live' && s.people > 0);
}

/** A room's state on its card: live now (people in it), or closed since its last meeting ended, or never held */
export function roomState(r: Pick<Room, 'live' | 'history'>): { kind: 'live'; people: number } | { kind: 'closed'; endedAt: string } | { kind: 'never' } {
    if (r.live) return { kind: 'live', people: r.live.people };
    const last = r.history.find((h) => h.endedAt) || r.history[0];
    return last ? { kind: 'closed', endedAt: last.endedAt || last.startedAt } : { kind: 'never' };
}
/** A code typed or pasted (a whole link, upper case, spaces): the code, or '' */
export function codeOf(value: string) {
    const v = String(value || '').trim();
    const fromLink = v.match(/\/meet\/([A-Za-z-]+)/);
    const letters = (fromLink ? fromLink[1] : v).toLowerCase().replace(/[^a-z]/g, '');
    return letters.length === 10 ? `${letters.slice(0, 3)}-${letters.slice(3, 7)}-${letters.slice(7)}` : '';
}

/** People for the invite list: those picked first (also when a search would hide them), then the others matching the search */
export function pickedFirst<P extends { id: string; name: string }>(people: P[], picked: string[], q: string): P[] {
    const query = q.trim().toLowerCase();
    const on = people.filter((p) => picked.includes(p.id));
    const rest = people.filter((p) => !picked.includes(p.id) && (!query || p.name.toLowerCase().includes(query)));
    return [...on, ...rest];
}
