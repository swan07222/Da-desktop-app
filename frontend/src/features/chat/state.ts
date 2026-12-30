import { createStore, useStore } from '../../shared/lib/store';
import type { Conv, Msg, State } from './types';

/** The largest attachment when the site does not say (an older one, or not asked yet) */
const MAX_FILE = 50 * 1024 * 1024;

/** Chat state for the whole tab: messages being sent and drafts survive moving to another page. */
const empty = (): State => ({
    convs: [], ready: false, listFailed: false, kept: false, current: '', msgs: {}, more: {}, behind: {}, cached: {}, failed: {}, pending: [], deleted: {}, mentions: {}, drafts: {}, notice: '', toEnd: 0, opened: 0,
    atEnd: false, away: false,
    editing: null, focus: null, shots: {}, codes: {}, replies: null, pins: [], replying: {}, maxFile: MAX_FILE, voices: {}
});

const store = createStore(empty());
export let me = '';
export const set = store.patch;
export const useChat = <T>(pick: (s: State) => T) => useStore(store, pick);
export const state = store.get;
/** The largest file this person may attach, as the site says with its chats; a copy kept on this PC (cached) says nothing */
export const noteLimit = (d: { maxAttachmentBytes?: number; cached?: boolean }) => { if (!d.cached) set({ maxFile: d.maxAttachmentBytes || MAX_FILE }); };
export const chatState = state;
/** Told each time the messages on their way, or not sent, change */
export function watchPending(fn: (list: State['pending']) => void) {
    let was = state().pending;
    store.subscribe(() => { const list = state().pending; if (list !== was) { was = list; fn(list); } });
}

// A fresh generation also invalidates delayed work when the same account signs in again.
export let generation = 0;
const resets = new Set<() => void>();
/** What a part of the chat keeps beside the state (timers, requests under way) goes with it */
export const onReset = (forget: () => void) => { resets.add(forget); };
export function resetChat() {
    generation++;
    me = '';
    clearVersions.clear();
    resets.forEach((forget) => forget());
    store.set(empty());
}
export function setAccount(account: string) { me = account; }

/** A hidden conversation: answers to older requests are dropped. */
const clearVersions = new Map<string, symbol>();

export const version = (id: string) => clearVersions.get(id) ?? generation;
export const forgetConv = (id: string) => { clearVersions.set(id, Symbol()); };

export const conv = (id: string) => state().convs.find((c) => c.id === id);
export const withConv = (c: Conv | undefined) => (!c ? state().convs : conv(c.id) ? state().convs.map((x) => (x.id === c.id ? c : x)) : [c, ...state().convs]);
export const lastSeq = (id: string) => { const l = state().msgs[id]; return (l && l.length && l[l.length - 1].seq) || 0; };

export const merge = (a: Msg[], b: Msg[]) => {
    const by = new Map<number, Msg>();
    for (const m of a) by.set(m.seq, m);
    // (deleted is the last word: an older answer does not bring it back)
    for (const m of b) if (!by.get(m.seq)?.deleted) by.set(m.seq, m);
    return [...by.values()].sort((x, y) => x.seq - y.seq);
};

/** Two parts of a conversation as one list when they touch (b's version of a message counts); null when some between are missing */
export function join(a: Msg[], b: Msg[]) {
    if (!a.length || !b.length) return a.length ? a : b;
    return b[0].seq <= a[a.length - 1].seq + 1 && a[0].seq <= b[b.length - 1].seq + 1 ? merge(a, b) : null;
}

// A push may already have delivered this message, with a more recent edit or reaction.
export function insertSent(list: Msg[], msg: Msg) {
    if (!list.length || list[list.length - 1].seq < msg.seq) return [...list, msg];
    const at = list.findIndex(m => m.seq >= msg.seq);
    return list[at].seq === msg.seq ? list : list.toSpliced(at, 0, msg);
}

/** Messages that changed (edited, recalled, reacted to): renewed where they are loaded, never added */
export function renewMsgs(id: string, got: Msg[]) {
    const list = state().msgs[id];
    const by = new Map(got.map((m) => [m.seq, m]));
    if (list?.some((m) => by.has(m.seq))) set({ msgs: { ...state().msgs, [id]: list.map((m) => (m.deleted ? m : by.get(m.seq) || m)) } });
}
export const replaceMsg = (id: string, msg: Msg) => renewMsgs(id, [msg]);
