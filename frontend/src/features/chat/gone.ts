import { cancelEdit, cancelReply } from './drafts';
import { set, state } from './state';
import type { Msg, Reply } from './types';
import { saveUnsent } from './unsent';

// A message deleted for everyone: what it said leaves this window, also where it was quoted, and nothing more is written about
// it. The site's live event chat { id, seq, change: 'delete' } says so; after a time without a connection the list does
// (Conv.deleted). The copy on this PC is cleaned by the main process (backend/chat/chatcache.js)

/** Only its number stays: what is new is asked for by numbers. Messages.tsx leaves it out */
const emptied = (m: Msg): Msg => ({ seq: m.seq, from: m.from, at: m.at, text: '', file: null, recalled: true, deleted: true });
const quoteGone = ({ seq, from, fromName }: Reply): Reply => ({ seq, from, fromName, text: '', file: '', gone: true });

function takeOff(id: string, gone: ReadonlySet<number>) {
    const quotes = (q?: Reply | null) => Boolean(q && !q.gone && gone.has(q.seq));
    const list = state().msgs[id];
    if (list) {
        const next = list.map((m) => (gone.has(m.seq) ? (m.deleted ? m : emptied(m)) : m.reply && quotes(m.reply) ? { ...m, reply: quoteGone(m.reply) } : m));
        if (next.some((m, i) => m !== list[i])) set({ msgs: { ...state().msgs, [id]: next } });
    }
    // the chat list, until its next answer brings the message before it
    const said = state().convs.find((c) => c.id === id)?.last;
    if (said && !said.deleted && gone.has(said.seq)) {
        set({ convs: state().convs.map((c) => (c.id === id ? { ...c, last: { seq: said.seq, from: said.from, at: said.at, text: '', file: '', deleted: true } } : c)) });
    }
    // still to be sent: the site would leave the quote out as well
    if (state().pending.some((p) => p.conv === id && quotes(p.reply))) {
        set({ pending: state().pending.map((p) => (p.conv === id && quotes(p.reply) ? { ...p, reply: null } : p)) });
        saveUnsent();
    }
    const editing = state().editing;
    if (editing?.conv === id && gone.has(editing.seq)) cancelEdit();
    if (quotes(state().replying[id])) cancelReply(id);
    const at = state().mentions[id];
    if (at && gone.has(at)) { const { [id]: _, ...mentions } = state().mentions; set({ mentions }); }
}

/** seqs: as the site sends them, so mostly numbers heard of before (the list says them again each time): those change nothing */
export function dropDeleted(id: string, seqs: unknown) {
    const known = state().deleted[id];
    const news = (Array.isArray(seqs) ? seqs : []).filter((x): x is number => Number.isSafeInteger(x) && !known?.has(x));
    if (!news.length) return;
    const all = new Set([...(known || []), ...news]);
    set({ deleted: { ...state().deleted, [id]: all } });
    takeOff(id, all);
}

/** Messages came in: an answer that was on its way when one of them was deleted still brings its words */
export const dropHeard = (id: string) => { const known = state().deleted[id]; if (known) takeOff(id, known); };
