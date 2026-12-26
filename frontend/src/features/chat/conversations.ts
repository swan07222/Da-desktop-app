import { getJson, post } from '../../shared/lib/api';
import { call, on } from '../../shared/lib/bridge';
import { t } from '../../shared/i18n/i18n';
import { chatIdOf } from '../../app/router';
import { path } from '../../shared/lib/path';
import { cancelEdit, NO_DRAFT, savedText, setDraft, takeAttach } from './drafts';
import { errorText, reason } from './errors';
import { w } from '../../shared/i18n/words';
import { togglePin } from './pins';
import { conv, forgetConv, generation, insertSent, lastSeq, me, merge, noteLimit, onReset, resetChat, set, state, version, withConv } from './state';
import type { Conv, Msg } from './types';

/** Project channels are not listed on the chat page or counted there; a link to one still opens it */
export const isListed = (c: { type: string }) => c.type !== 'project';

let listVersion = 0;

export async function loadList() {
    const mine = (listVersion += 1);
    // through the main process: the site's list, or the copy kept on this PC when the site is out of reach ({ cached })
    const d = await call<{ conversations: Conv[]; cached?: boolean; maxAttachmentBytes?: number }>('chat.list');
    if (mine !== listVersion) return;
    noteLimit(d);
    set({ convs: d.conversations || [], ready: true });
}

// live from the main process: the list after each change (pins first), and new messages fetched at once on every push
let hooked = false;

export function hookChatEvents() {
    if (hooked) return;
    hooked = true;
    on('signed-out', resetChat);
    on('live', (m: { event?: string; data?: { id?: unknown; gone?: unknown } }) => {
        if (m?.event === 'chat' && m.data?.gone === true && typeof m.data.id === 'string') leftConv(m.data.id);
    });
    on('chat-list', (d: { conversations?: Conv[]; maxAttachmentBytes?: number }) => {
        if (!me || !Array.isArray(d?.conversations)) return;
        listVersion += 1;
        noteLimit(d);
        set({ convs: d.conversations, ready: true });
    });
    on('chat-messages', (d: { id?: string; messages?: Msg[]; after?: number }) => {
        if (!d?.id || !Array.isArray(d.messages) || !state().msgs[d.id]) return;
        take(d.id, d.messages, d.after);
    });
}

/**
 * New messages for a loaded conversation, never past a hole: while it is behind the newest, or when some between are missing
 * (after: the message these follow), only the ones already shown are renewed, and what is missing is asked for
 */
function take(id: string, got: Msg[], after?: number) {
    const last = lastSeq(id);
    const first = got.find((m) => m.seq > last);
    const hole = Boolean(last && first && first.seq > last + 1 && after !== undefined && (!after || after > last));
    const list = state().behind[id] || hole ? got.filter((m) => m.seq <= last) : got;
    set({ msgs: { ...state().msgs, [id]: merge(state().msgs[id] || [], list) } });
    if (hole && !state().behind[id]) void loadNewer(id);
}

/** Only the end of a copy kept here that has no hole in it (it holds pages read at different times) */
function lastRun(list: Msg[]) {
    let from = list.length;
    while (from > 1 && list[from - 1].seq - list[from - 2].seq <= 1) from -= 1;
    return from > 1 ? list.slice(from - 1) : list;
}

type Answer = { conversation: Conv; messages: Msg[]; hasMore: boolean; maxAttachmentBytes?: number; cached?: boolean };

// through the main process (its copy on this PC answers when the site is out of reach)
const messages = (id: string, query = '') => {
    const m = /^\?(after|before)=(\d+)$/.exec(query);
    const started = generation;
    return call<Answer>('chat.messages', id, m ? { [m[1]]: Number(m[2]) } : undefined).then((d) => {
        if (started === generation) noteLimit(d);
        const got = d.cached ? lastRun(d.messages || []) : d.messages || [];
        // the copy does not say whether there are older ones: they can be asked for once the site is back
        return { ...d, messages: got, hasMore: d.cached ? got.length > 0 : Boolean(d.hasMore) };
    });
};

/** seq: a message to show (from search); older pages are loaded around it */
export async function openConv(id: string, seq = 0) {
    // an edit left unfinished: its text is not a draft, the draft from before it comes back
    if (state().editing && state().editing?.conv !== id) cancelEdit();
    const drafts = state().drafts[id] ? state().drafts : { ...state().drafts, [id]: { ...NO_DRAFT, text: savedText(id) } };
    set({ current: id, notice: '', drafts, toEnd: state().toEnd + 1, focus: seq ? { conv: id, seq, n: (state().focus?.n || 0) + 1 } : null });
    takeAttach();
    await loadThread(id, seq);
}

/** The conversation's messages again, after they did not load */
export function reopen(id: string) {
    const { [id]: _, ...failed } = state().failed;
    set({ failed });
    return loadThread(id, wanted(id));
}
/** The message that was to be shown (a search result), if any */
const wanted = (id: string) => { const f = state().focus; return f?.conv === id ? f.seq : 0; };

/** The last load asked of each conversation: the answer to an earlier one must not replace it */
const loads = new Map<string, symbol>();

async function loadThread(id: string, seq: number) {
    const v = version(id);
    const load = Symbol();
    loads.set(id, load);
    const old = () => v !== version(id) || loads.get(id) !== load;
    try {
        const have = state().msgs[id];
        const needOlder = seq && (!have || !have.length || have[0].seq > seq);
        const d = await messages(id, needOlder ? `?before=${seq + 30}` : '');
        if (old()) return;
        if (d.cached && !d.messages.length && !have) throw new Error('not kept'); // out of reach and no copy here: not an empty chat
        let list = d.messages;
        let more = d.hasMore;
        let behind = false;
        if (needOlder && list.length && d.conversation && list[list.length - 1].seq < d.conversation.seq) {
            // the newer ones after the page around the message
            const after = await messages(id, `?after=${list[list.length - 1].seq}`);
            if (old()) return;
            list = merge(list, after.messages);
            behind = after.messages.length > 0 && list[list.length - 1].seq < (after.conversation || d.conversation).seq;
        }
        // the pages already loaded (older ones too) stay: a search hit among them is still there to scroll to
        // only when the two touch: with a gap (many messages came while this chat was closed and not followed) the newest page
        // replaces the old ones, so loading older ones fills the gap instead of leaving it unseen
        // A live push or send can finish during the request. Merge against the current thread.
        const current = state().msgs[id];
        if (!needOlder && current?.length && (!list.length || list[0].seq <= current[current.length - 1].seq + 1)) {
            list = merge(current, list);
            more = state().more[id] ?? more;
        } else if (needOlder && current?.length && !behind && list.length) {
            // pushed while the pages around the message were asked for
            const last = list[list.length - 1].seq;
            list = merge(list, current.filter((m) => m.seq > last));
        }
        const { [id]: _f, ...failed } = state().failed;
        set({
            failed, behind: { ...state().behind, [id]: behind },
            msgs: { ...state().msgs, [id]: list }, more: { ...state().more, [id]: more }, convs: withConv(d.conversation),
            ...(id === state().current ? { toEnd: state().toEnd + 1, opened: state().opened + 1 } : {})
        });
    } catch (err) {
        if (old()) return;
        if (state().msgs[id]) { if (id === state().current) set({ notice: reason(err) }); return; }
        // nothing to show: said where the messages would be, with a way to try again (poll does too, unless it is no use)
        const { status = 0, message = '' } = (err || {}) as { status?: number; message?: string };
        const refused = status === 403 || status === 404;
        set({ failed: { ...state().failed, [id]: { text: refused ? errorText(message) : w().loadFailed, again: !refused } } });
    } finally {
        if (loads.get(id) === load) loads.delete(id);
    }
}

export function closeConv() {
    cancelEdit();
    set({ current: '', notice: '' });
}

const older = new Set<string>();

export async function loadOlder(id: string) {
    const first = state().msgs[id]?.[0];
    if (!first || older.has(id)) return;
    const started = generation;
    older.add(id);
    const v = version(id);
    try {
        const d = await messages(id, `?before=${first.seq}`);
        if (v !== version(id)) return;
        set({ msgs: { ...state().msgs, [id]: [...d.messages.filter((m) => m.seq < (state().msgs[id]?.[0]?.seq ?? Infinity)), ...(state().msgs[id] || [])] }, more: { ...state().more, [id]: d.hasMore } });
    } catch (err) {
        if (v === version(id) && id === state().current) set({ notice: reason(err) }); // the button stays: try again
    } finally {
        if (started === generation) older.delete(id);
    }
}

const newer = new Set<string>();

/** The messages after the last one loaded; the conversation is no longer behind once they reach the newest */
export async function loadNewer(id: string) {
    const from = lastSeq(id);
    if (!from || newer.has(id)) return;
    const started = generation;
    newer.add(id);
    const v = version(id);
    try {
        const d = await messages(id, `?after=${from}`);
        // another part of the conversation was loaded meanwhile: these no longer follow it
        if (v !== version(id) || lastSeq(id) < from) return;
        const list = merge(state().msgs[id] || [], d.messages);
        const behind = d.messages.length > 0 && Boolean(d.conversation) && list[list.length - 1].seq < d.conversation.seq;
        set({ msgs: { ...state().msgs, [id]: list }, behind: { ...state().behind, [id]: behind }, convs: withConv(d.conversation) });
    } catch (err) {
        if (v === version(id) && id === state().current) set({ notice: reason(err) });
    } finally {
        if (started === generation) newer.delete(id);
    }
}

/** A sent message joins the list. Written while others wrote too: the ones between are asked for */
export function addSent(id: string, msg: Msg, toEnd = 0) {
    const list = state().msgs[id];
    const end = { toEnd: state().toEnd + toEnd };
    // it follows messages that are not loaded: the newest ones are shown, and it is among them
    if (state().behind[id]) { set(end); if (id === state().current) void loadThread(id, 0); return; }
    const last = lastSeq(id);
    if (last && msg.seq > last + 1) {
        set(end);
        const v = version(id);
        void loadNewer(id).then(() => { if (v === version(id) && state().msgs[id] && !state().behind[id]) set({ msgs: { ...state().msgs, [id]: insertSent(state().msgs[id], msg) } }); });
        return;
    }
    set({ msgs: { ...state().msgs, [id]: insertSent(list || [], msg) }, ...end });
    if (!list && id === state().current) void loadThread(id, 0);
}

export async function poll() {
    if (document.hidden) return; // a hidden window is not polled
    try {
        const started = generation;
        await loadList();
        if (started !== generation) return;
        const id = state().current;
        const c = conv(id);
        if (state().failed[id]?.again && !loads.has(id)) { await loadThread(id, wanted(id)); return; } // what went wrong stays shown meanwhile
        if (!c || !state().msgs[id] || state().behind[id] || c.seq <= lastSeq(id)) return;
        const v = version(id);
        const d = await messages(id, `?after=${lastSeq(id)}`);
        if (id !== state().current || v !== version(id)) return;
        const last = lastSeq(id);
        set({ msgs: { ...state().msgs, [id]: [...(state().msgs[id] || []), ...d.messages.filter((m) => m.seq > last)] }, convs: withConv(d.conversation) });
    } catch (err) {
        /* 401: signed out (see above); offline: the next poll tries again */
    }
}

// Someone typing: the push names only the conversation and on/off (the names come with the list). Shown at once, without a
// fetch, and dropped 6 s after the last signal (the site sends one every 2 s while typing and forgets it after 5 s); the next
// list from the site replaces it either way
const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();

const markTyping = (id: string, on: boolean) =>
    set({ convs: state().convs.map((c) => (c.id !== id ? c : { ...c, typing: on ? (c.typing.length ? c.typing : ['']) : [] })) });

export function typingHint(id: string, on: boolean) {
    clearTimeout(typingTimers.get(id));
    typingTimers.delete(id);
    if (!state().convs.some((c) => c.id === id)) return;
    markTyping(id, on);
    if (on) typingTimers.set(id, setTimeout(() => { typingTimers.delete(id); markTyping(id, false); }, 6000));
}

/** The conversation is on screen: the server marks it read (others see "Read"), the count here goes to 0. */
const reading = new Set<string>();

export function markRead(id: string) {
    const c = conv(id);
    if (!c || !c.unread || reading.has(id) || !state().msgs[id]) return;
    const started = generation;
    reading.add(id);
    const { [id]: _, ...mentions } = state().mentions;
    set({ convs: state().convs.map((x) => (x.id === id ? { ...x, unread: 0 } : x)), mentions });
    void call('chat.read', id).catch(() => {}).finally(() => { if (started === generation) reading.delete(id); });
}

/** Someone @mentioned me in this conversation (the main process's 'chat-mention'): marked in the list until read */
export function mentioned(id: string) {
    if (state().current === id) return;
    set({ mentions: { ...state().mentions, [id]: true } });
}

/** Hidden for this person only: off the list until someone writes again. */
export async function hideConv(id: string) {
    const v = version(id);
    await post(path`/chat/api/c/${id}/hide`);
    if (v !== version(id)) return;
    dropConv(id);
    void loadList().catch(() => {});
}

/** Off this window: its messages, what was being sent, its pin and its draft */
function dropConv(id: string) {
    forgetConv(id);
    const { [id]: _m, ...msgs } = state().msgs;
    const { [id]: _o, ...more } = state().more;
    const { [id]: _b, ...behind } = state().behind;
    const { [id]: _f, ...failed } = state().failed;
    set({ msgs, more, behind, failed, pending: state().pending.filter((p) => p.conv !== id), convs: state().convs.filter((c) => c.id !== id) });
    if (state().pins.includes(id)) togglePin(id);
    setDraft(id, NO_DRAFT);
}

/** Groups being left from this window: nobody needs to be told about their own click */
const leaving = new Set<string>();

/** Leave a group. The live event may come before the answer, or not at all: either way it goes without a message */
export async function leaveGroup(id: string) {
    const started = generation;
    leaving.add(id);
    try {
        await post(path`/chat/api/c/${id}/leave`);
        if (started === generation) leftConv(id);
    } finally {
        if (started === generation) leaving.delete(id);
    }
}

/** No longer in this group (removed, or left on another device): nothing of it stays to be sent. An id not known here changes nothing */
function leftConv(id: string) {
    const c = conv(id);
    const open = state().current === id;
    if (!me || !(c || open || Object.hasOwn(state().msgs, id) || Object.hasOwn(state().drafts, id) || state().pending.some((p) => p.conv === id) || savedText(id))) return;
    for (const p of state().pending) if (p.conv === id && p.file && !p.failed) void call('site.cancel', p.cid).catch(() => {});
    if (state().editing?.conv === id) cancelEdit();
    const { [id]: _r, ...replying } = state().replying;
    const { [id]: _a, ...mentions } = state().mentions;
    set({ replying, mentions });
    dropConv(id);
    listVersion += 1; // a list asked for before this still holds the group
    if (!open) return;
    set({ current: '', notice: leaving.has(id) ? '' : t('chat.store.noLongerInGroup', { title: c?.title || '' }) });
    if (chatIdOf(location.pathname) === id) history.replaceState(history.state, '', `/chat${location.search}`);
}

let repliesAsked = false;

export function loadReplies(force = false) {
    if (repliesAsked && !force) return;
    const started = generation;
    repliesAsked = true;
    getJson<{ replies: string[] }>('/chat/api/quick-replies')
        .then((d) => { if (started === generation) set({ replies: d.replies }); },
            () => { if (started === generation) repliesAsked = false; });
}

onReset(() => {
    listVersion++;
    for (const timer of typingTimers.values()) clearTimeout(timer);
    typingTimers.clear();
    older.clear();
    newer.clear();
    loads.clear();
    reading.clear();
    leaving.clear();
    repliesAsked = false;
});
