import { t } from '../../shared/i18n/i18n';
import { call } from '../../shared/lib/bridge';
import { keepText } from './drafts';
import { generation, me, onReset, set, state } from './state';
import type { Msg, Pending, State } from './types';

/**
 * The messages still shown as "sending" in a conversation: a pending one whose message the live push has already brought is
 * shown once, as that message. Matched one to one: by the cid it was sent with when the site sends it back (clientId), else a
 * text-only message of mine with the same text that came after it was sent. Each message stands for one pending message only,
 * so the same words sent twice show twice. One that was refused is not looked for by its words; one that got no answer is.
 */
export function unconfirmed(pending: Pending[], list: Msg[], who: string, conv: string): Pending[] {
    const mine = pending.filter((p) => p.conv === conv);
    if (!mine.length) return mine;
    const taken = new Set<number>();
    const gone = new Set<Pending>();
    // first the sure matches (the site echoed the cid)
    for (const p of mine) {
        const m = list.find((x) => x.clientId && x.clientId === p.cid && !taken.has(x.seq));
        if (m) { taken.add(m.seq); gone.add(p); }
    }
    // then by text, oldest pending first, each message once
    for (const p of mine) {
        if (gone.has(p) || (p.failed && !p.unsure) || p.file || !p.text) continue;
        const m = list.find((x) => !taken.has(x.seq) && !x.clientId && x.from === who && x.text === p.text && !x.file && x.seq > (p.after ?? Infinity));
        if (m) { taken.add(m.seq); gone.add(p); }
    }
    return mine.filter((p) => !gone.has(p));
}

/** What of a message is kept for the next start: words only (a file is not on disk for the app any more then) */
type Kept = Pick<Pending, 'cid' | 'conv' | 'at' | 'text' | 'shots' | 'after' | 'mentions' | 'reply' | 'why' | 'unsure'>;
/** What the last run left was read: before that nothing is written over it */
let loaded = false;

/** The messages on their way or not sent, for the next start: told at every change, as the app may be closed any moment */
export function saveUnsent() {
    if (!loaded || !me) return;
    const list: Kept[] = state().pending.filter((p) => p.text && !p.file && !p.studio)
        .map(({ cid, conv, at, text, shots, after, mentions, reply, why, unsure, failed }) => ({ cid, conv, at, text, shots, after, mentions, reply, ...(failed ? { why, unsure } : {}) }));
    void call('chat.saveUnsent', list).catch(() => { /* still in this window; the next change tries again */ });
}

let keys = 0;
/** A key for a message shown before it is sent (its own for each try) */
export const newKey = () => (keys += 1);

/** The messages the last run could not send: shown in their chats again, with Retry. Answers which chats */
export async function loadUnsent(): Promise<string[]> {
    const started = generation;
    const got = await call<Kept[]>('chat.unsent').catch(() => null);
    if (started !== generation) return [];
    loaded = true;
    const here = new Set(state().pending.map((p) => p.cid));
    const old = (Array.isArray(got) ? got : []).filter((m) => m?.cid && m.conv && m.text && !here.has(m.cid)).map((m): Pending => ({
        cid: m.cid, conv: m.conv, at: m.at, text: m.text, shots: m.shots || [], after: m.after, mentions: m.mentions, reply: m.reply,
        key: newKey(), file: null, progress: 0, failed: true,
        // still on its way when the app was closed: it may have arrived
        why: m.why || t('chat.store.closedWhileSending'), unsure: m.unsure ?? !m.why
    }));
    if (old.length) set({ pending: [...old, ...state().pending] });
    saveUnsent();
    return [...new Set(old.map((p) => p.conv))];
}

/** Messages came in: one shown as not sent that is among them has arrived after all */
export function settle(id: string) {
    const waiting = state().pending.filter((p) => p.conv === id && p.failed);
    const list = state().msgs[id];
    if (!waiting.length || !list) return;
    const left = new Set(unconfirmed(state().pending, list, me, id));
    const arrived = new Set(waiting.filter((p) => !left.has(p)));
    if (!arrived.size) return;
    set({ pending: state().pending.filter((p) => !arrived.has(p)) });
    keepText(id);
    saveUnsent();
}

/** Begun and not sent: words, a file or shots in the box, or a recording */
const begun = (s: State, id: string) => {
    const d = s.drafts[id];
    return Boolean(d && (d.text.trim() || d.file || d.shots.length)) || Object.hasOwn(s.voices, id);
};
/** What waits in a conversation, for its row in the list: a message that did not go, or one that was begun */
export const waitingIn = (s: State, id: string) => (s.pending.some((p) => p.conv === id && p.failed) ? 'unsent' : begun(s, id) ? 'draft' : '');

/** The message that waits there: one that did not go, else the one begun (a recording has no words) */
export function waitsWith(s: State, id: string): Pick<Pending, 'text' | 'file' | 'shots' | 'voice' | 'studio'> | undefined {
    const p = s.pending.find((x) => x.conv === id && x.failed);
    if (p) return p;
    const d = s.drafts[id];
    return Object.hasOwn(s.voices, id) && !d?.text.trim() ? { text: '', file: null, shots: [], voice: s.voices[id].ms } : d;
}

/**
 * How many messages signing out would delete: not sent, on their way, or begun. The chats were not opened in this run: as they
 * are kept on this PC
 */
export async function unsentWords() {
    if (loaded) return state().pending.length + [...new Set([...Object.keys(state().drafts), ...Object.keys(state().voices)])].filter((id) => begun(state(), id)).length;
    const [list, drafts] = await Promise.all([call<Kept[]>('chat.unsent').catch(() => null), call<Record<string, string>>('chat.drafts').catch(() => null)]);
    return (Array.isArray(list) ? list.length : 0) + Object.values(drafts || {}).filter((text) => String(text).trim()).length;
}

onReset(() => { loaded = false; });
