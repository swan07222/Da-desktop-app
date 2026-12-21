import { ApiError, getJson, post } from '../../shared/lib/api';
import { fmtBytes } from '../../shared/lib/format';
import { getLang, t } from '../../shared/i18n/i18n';
import { submitMessage, type SendAnswer } from './submitMessage';
import { call, on } from '../../shared/lib/bridge';
import { w } from '../../shared/i18n/words';
import { liveSend } from '../../shared/lib/live';
import { path } from '../../shared/lib/path';
import { createStore, useStore } from '../../shared/lib/store';

/** Chat state for the whole tab: messages being sent and drafts survive moving to another page. */
export type Member = { id: string; name: string; photo: string; online?: boolean; lastSeen?: string | null };
/** Group: how far another member has read; they read message s when from < s <= read (from: where they joined or cleared) */
export type ReadMark = { id: string; read: number; from: number };
export type Last = { seq: number; from: string; fromName?: string; at: string; text: string; file: string; voice?: boolean; recalled?: boolean; system?: string };
export type Conv = {
    id: string; type: string; title: string; initials: string; photo: string; members: Member[];
    seq: number; last: Last | null;
    unread: number; typing: string[]; peerRead: number; readBy?: ReadMark[];
    online?: boolean; lastSeen?: string | null; projectId?: string; projectUrl?: string; owner?: string;
};
type SystemInfo = { kind: 'delivery' | 'approved' | 'changes' | string; by?: string; note?: string; shot?: string; auto?: boolean; url: string };
type MsgFile = { name: string; size: number; image: boolean; audio?: boolean; expired?: boolean };
/** The message a reply answers, as the site shows it on the reply */
export type Reply = { seq: number; from: string; fromName?: string; text: string; file: string; voice?: boolean; image?: boolean };
/** One emoji on a message: how many, whether I am one of them, and who (first few names) */
export type Reaction = { emoji: string; count: number; mine: boolean; names?: string[] };
export type Msg = {
    seq: number; id?: string; from: string; fromName?: string; fromPhoto?: string; at: string; text: string; file: MsgFile | null;
    fileExpired?: boolean; editedAt?: string; shots?: string[]; recalled?: boolean; recalledAt?: string | null;
    original?: { text: string; file: { name: string; size: number } | null; shots: string[] };
    system?: SystemInfo; changeUntil?: string;
    reply?: Reply | null; forwarded?: { from: string; fromName?: string } | null; reactions?: Reaction[]; voice?: { ms: number } | null;
    /** the cid it was sent with (only if the site sends it back): matches it to the message shown while sending */
    clientId?: string;
};
/** Project channels are not listed on the chat page or counted there; a link to one still opens it */
export const isListed = (c: { type: string }) => c.type !== 'project';
/** A shot as the reader may see it (GET /chat/api/shots) */
export type Shot = { id: string; projectId: string; projectTitle: string; code: string; status: string; label: string; thumbnail: string | null; url: string };
/** cid: made here once per message, sent again on a retry so the server keeps one copy */
export type Pending = { after?: number; key: number; conv: string; at: string; text: string; file: File | null; shots: Shot[]; progress: number; failed: boolean; cid: string; mentions?: string[]; reply?: Reply | null; voice?: number };
export type Draft = { text: string; file: File | null; shots: Shot[] };
/** The message being edited in the box; saved: what the box held before */
type Editing = { conv: string; seq: number; saved: string };

type State = {
    convs: Conv[];
    ready: boolean;
    current: string;
    msgs: Record<string, Msg[]>;
    more: Record<string, boolean>;
    pending: Pending[];
    /** conversations where someone @mentioned me, until read */
    mentions: Record<string, boolean>;
    drafts: Record<string, Draft>;
    notice: string;
    /** goes up when the message list has to show its end */
    toEnd: number;
    /** goes up when a conversation has been loaded */
    opened: number;
    editing: Editing | null;
    /** a message to show and mark for a moment (a search result) */
    focus: { conv: string; seq: number; n: number } | null;
    /** shot cards by id (null: not found / not allowed) */
    shots: Record<string, Shot | null>;
    /** shot codes as found for one conversation: conv → CODE → card */
    codes: Record<string, Record<string, Shot | null>>;
    replies: string[] | null;
    pins: string[];
    /** the message being answered, per conversation */
    replying: Record<string, Reply>;
};

const empty = (): State => ({
    convs: [], ready: false, current: '', msgs: {}, more: {}, pending: [], mentions: {}, drafts: {}, notice: '', toEnd: 0, opened: 0,
    editing: null, focus: null, shots: {}, codes: {}, replies: null, pins: [], replying: {}
});
const store = createStore(empty());
let me = '';
const set = store.patch;
export const useChat = <T>(pick: (s: State) => T) => useStore(store, pick);
const state = store.get;
export const chatState = state;

// A fresh generation also invalidates delayed work when the same account signs in again.
let generation = 0;
function resetChat() {
    generation++;
    listVersion++;
    me = '';
    clearVersions.clear();
    for (const timer of typingTimers.values()) clearTimeout(timer);
    typingTimers.clear();
    clearTimeout(shotTimer);
    wantIds.clear();
    wantCodes.clear();
    older.clear();
    reading.clear();
    stopped.clear();
    sendingBy.clear();
    repliesAsked = false;
    lostNotice = '';
    try { sessionStorage.removeItem(ATTACH); } catch { /* storage unavailable */ }
    store.set(empty());
}

/** The chat page is shown for this account (from a layout effect, before paint): another account's chats are dropped */
export function start(account: string) {
    hookChatEvents();
    if (me === account) return;
    if (me) resetChat();
    me = account;
    set({ pins: savedPins() });
}

const MAX_FILE = 50 * 1024 * 1024;
export const MAX_SHOTS = 5;
export const tooBig = () => t('chat.store.fileTooLargeMax50');
const actionFailed = () => t('chat.store.theActionFailedTryAgain');
export const loadFailed = () => t('chat.store.couldNotLoadContactsTry');

/** The server's error code in the reader's language; data: the rest of its answer (max: a size limit in bytes) */
function errorText(code: string, data?: unknown) {
    const max = Number((data as { max?: unknown } | null)?.max) || 0;
    if (code === 'file too large' && max) return t('chat.store.fileTooLargeMax', { size: fmtBytes(max, { trim: true }) });
    if (code === 'daily file quota') return t('chat.store.dailyFileQuota', { size: max ? fmtBytes(max, { trim: true }) : '' });
    const known: Record<string, string> = {
        'not found': t('chat.store.thisConversationIsGoneOr'),
        'not allowed': t('chat.store.youAreNotAllowedTo'),
        'person not found': t('chat.store.thatPersonCouldNotBe'),
        'file too large': tooBig(),
        empty: t('chat.store.typeAMessageOrChoose'),
        'too many messages': t('chat.store.youAreSendingTooFast'),
        'too many searches': t('chat.store.tooManySearches'),
        'send failed': t('chat.store.theServerCouldNotSave'),
        'upload failed': t('chat.store.theFileUploadFailedTry')
    };
    if (Object.hasOwn(known, code)) return known[code];
    return code && !/^([a-z ]+|\d+)$/.test(code) ? code : actionFailed();
}
// A 401 needs nothing here: the main process has signed out already and says 'signed-out'; the window then draws the sign-in
export function reason(err: unknown) {
    if (!(err instanceof ApiError)) return actionFailed();
    return errorText(err.message, err.data);
}

// ---------- pinned conversations: kept in this browser, per account
const pinKey = () => `m3d.chat.pins.${me}`;
function savedPins(): string[] {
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

// ---------- drafts: the text also survives a reload (a file cannot)
const draftKey = (id: string) => `m3d.chat.draft.${me}.${id}`;
const NO_DRAFT: Draft = { text: '', file: null, shots: [] };
function savedText(id: string) { try { return sessionStorage.getItem(draftKey(id)) || ''; } catch { return ''; } }
export function setDraft(id: string, change: Partial<Draft>) {
    const draft = { ...(state().drafts[id] || NO_DRAFT), ...change };
    set({ drafts: { ...state().drafts, [id]: draft } });
    if (state().editing?.conv === id) return; // the text of a message being edited is not a draft
    try { if (draft.text) sessionStorage.setItem(draftKey(id), draft.text); else sessionStorage.removeItem(draftKey(id)); } catch { /* kept in memory only */ }
}
/** What is typed in a conversation's box now */
export const draftText = (id: string) => state().drafts[id]?.text || '';
export function useDraft(id: string) { return useChat((s) => s.drafts[id]) || NO_DRAFT; }
export function stageFile(id: string, file: File | null) {
    if (file && file.size > MAX_FILE) { set({ notice: t('chat.store.fileIsTooLarge', { name: file.name }) }); return; }
    setDraft(id, { file });
    set({ notice: '' });
}
export function attachShot(id: string, shot: Shot) {
    const d = state().drafts[id] || NO_DRAFT;
    if (d.shots.some((s) => s.id === shot.id)) return;
    if (d.shots.length >= MAX_SHOTS) { set({ notice: t('chat.store.atMostShots', { n: MAX_SHOTS }) }); return; }
    set({ shots: { ...state().shots, [shot.id]: shot } });
    setDraft(id, { shots: [...d.shots, shot] });
}
export const detachShot = (id: string, shotId: string) => setDraft(id, { shots: (state().drafts[id] || NO_DRAFT).shots.filter((s) => s.id !== shotId) });

/** "Ask about this shot" on another page leaves the shot here for the conversation it opened */
const ATTACH = 'm3d.chat.attach'; // left by ask.ts
export function takeAttach() {
    let v: { conv?: string; shot?: Shot } | null = null;
    try { v = JSON.parse(sessionStorage.getItem(ATTACH) || 'null'); } catch { v = null; }
    if (!v?.conv || !v.shot?.id || v.conv !== state().current) return;
    try { sessionStorage.removeItem(ATTACH); } catch { /* read once anyway */ }
    if (!state().drafts[v.conv]) setDraft(v.conv, { text: savedText(v.conv) });
    attachShot(v.conv, v.shot);
}

// ---------- conversations
let listVersion = 0;
/** A hidden conversation: answers to older requests are dropped. */
const clearVersions = new Map<string, symbol>();
const version = (id: string) => clearVersions.get(id) ?? generation;
const conv = (id: string) => state().convs.find((c) => c.id === id);
const withConv = (c: Conv | undefined) => (!c ? state().convs : conv(c.id) ? state().convs.map((x) => (x.id === c.id ? c : x)) : [c, ...state().convs]);

export async function loadList() {
    const mine = (listVersion += 1);
    // through the main process: the site's list, or the copy kept on this PC when the site is out of reach ({ cached })
    const d = await call<{ conversations: Conv[]; cached?: boolean }>('chat.list');
    if (mine === listVersion) set({ convs: d.conversations || [], ready: true });
}

// live from the main process: the list after each change (pins first), and new messages fetched at once on every push
let hooked = false;
export function hookChatEvents() {
    if (hooked) return;
    hooked = true;
    on('signed-out', resetChat);
    on('chat-list', (d: { conversations?: Conv[] }) => { if (me && Array.isArray(d?.conversations)) { listVersion += 1; set({ convs: d.conversations, ready: true }); } });
    on('chat-messages', (d: { id?: string; messages?: Msg[] }) => {
        if (!d?.id || !Array.isArray(d.messages) || !state().msgs[d.id]) return;
        set({ msgs: { ...state().msgs, [d.id]: merge(state().msgs[d.id] || [], d.messages) } });
    });
}

type Answer = { conversation: Conv; messages: Msg[]; hasMore: boolean };
// through the main process (its copy on this PC answers when the site is out of reach)
const messages = (id: string, query = '') => {
    const m = /^\?(after|before)=(\d+)$/.exec(query);
    return call<Answer>('chat.messages', id, m ? { [m[1]]: Number(m[2]) } : undefined).then((d) => ({ ...d, messages: d.messages || [], hasMore: Boolean(d.hasMore) }));
};
const lastSeq = (id: string) => { const l = state().msgs[id]; return (l && l.length && l[l.length - 1].seq) || 0; };
const merge = (a: Msg[], b: Msg[]) => {
    const by = new Map<number, Msg>();
    for (const m of a) by.set(m.seq, m);
    for (const m of b) by.set(m.seq, m);
    return [...by.values()].sort((x, y) => x.seq - y.seq);
};

// A push may already have delivered this message, with a more recent edit or reaction.
function insertSent(list: Msg[], msg: Msg) {
    if (!list.length || list[list.length - 1].seq < msg.seq) return [...list, msg];
    const at = list.findIndex(m => m.seq >= msg.seq);
    return list[at].seq === msg.seq ? list : list.toSpliced(at, 0, msg);
}

/** seq: a message to show (from search); older pages are loaded around it */
export async function openConv(id: string, seq = 0) {
    const v = version(id);
    // an edit left unfinished: its text is not a draft, the draft from before it comes back
    if (state().editing && state().editing?.conv !== id) cancelEdit();
    const drafts = state().drafts[id] ? state().drafts : { ...state().drafts, [id]: { ...NO_DRAFT, text: savedText(id) } };
    set({ current: id, notice: '', drafts, toEnd: state().toEnd + 1, focus: seq ? { conv: id, seq, n: (state().focus?.n || 0) + 1 } : null });
    takeAttach();
    try {
        const have = state().msgs[id];
        const needOlder = seq && (!have || !have.length || have[0].seq > seq);
        const d = await messages(id, needOlder ? `?before=${seq + 30}` : '');
        if (v !== version(id)) return;
        let list = d.messages;
        let more = d.hasMore;
        if (needOlder && list.length && d.conversation && list[list.length - 1].seq < d.conversation.seq) {
            // the newer ones after the page around the message
            const after = await messages(id, `?after=${list[list.length - 1].seq}`);
            if (v !== version(id)) return;
            list = merge(list, after.messages);
            more = d.hasMore;
        }
        // the pages already loaded (older ones too) stay: a search hit among them is still there to scroll to
        // only when the two touch: with a gap (many messages came while this chat was closed and not followed) the newest page
        // replaces the old ones, so loading older ones fills the gap instead of leaving it unseen
        // A live push or send can finish during the request. Merge against the current thread.
        const current = state().msgs[id];
        if (!needOlder && current?.length && (!list.length || list[0].seq <= current[current.length - 1].seq + 1)) {
            list = merge(current, list);
            more = state().more[id] ?? more;
        }
        set({
            msgs: { ...state().msgs, [id]: list }, more: { ...state().more, [id]: more }, convs: withConv(d.conversation),
            ...(id === state().current ? { toEnd: state().toEnd + 1, opened: state().opened + 1 } : {})
        });
    } catch (err) {
        if (v !== version(id)) return;
        const text = reason(err);
        if (id === state().current) set({ notice: text });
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

export async function poll() {
    if (document.hidden) return; // a hidden window is not polled
    try {
        const started = generation;
        await loadList();
        if (started !== generation) return;
        const id = state().current;
        const c = conv(id);
        if (!c || !state().msgs[id] || c.seq <= lastSeq(id)) return;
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

/** One message changed (edited, recalled) somewhere: fetched again if it is loaded here */
export async function refreshMsg(id: string, seq: number) {
    if (!state().msgs[id]?.some((m) => m.seq === seq)) return;
    const v = version(id);
    try {
        const d = await getJson<{ message: Msg }>(path`/chat/api/c/${id}/messages/${seq}`);
        if (v !== version(id)) return;
        replaceMsg(id, d.message);
    } catch { /* the next poll shows it */ }
}
function replaceMsg(id: string, msg: Msg) {
    const list = state().msgs[id];
    if (list) set({ msgs: { ...state().msgs, [id]: list.map((m) => (m.seq === msg.seq ? msg : m)) } });
}

/** The words a reply shows of a message */
export const quoteOf = (m: Msg): Reply => ({
    seq: m.seq, from: m.from, fromName: m.fromName, text: (m.text || '').slice(0, 200), file: m.file?.name || '', voice: Boolean(m.voice), image: Boolean(m.file?.image)
});
export function startReply(id: string, m: Msg) {
    cancelEdit();
    set({ replying: { ...state().replying, [id]: quoteOf(m) } });
    setTimeout(() => window.dispatchEvent(new Event('m3d:compose')));
}
export function cancelReply(id: string) {
    if (!state().replying[id]) return;
    const next = { ...state().replying };
    delete next[id];
    set({ replying: next });
}
export const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏', '👌', '🎉'];
/** The same emoji again takes mine off */
export async function reactMsg(id: string, seq: number, emoji: string) {
    const v = version(id);
    try {
        const d = await post<{ message: Msg }>(path`/chat/api/c/${id}/messages/${seq}/react`, JSON.stringify({ emoji }), { headers: { 'content-type': 'application/json' } });
        if (v !== version(id)) return;
        if (d?.message) replaceMsg(id, d.message);
    } catch (err) {
        if (v !== version(id)) return;
        set({ notice: reason(err) });
    }
}
/** To up to 10 conversations; throws the site's words */
export async function forwardMsg(id: string, seq: number, to: string[]) {
    const v = version(id);
    await post(path`/chat/api/c/${id}/messages/${seq}/forward`, JSON.stringify({ to }), { headers: { 'content-type': 'application/json' } });
    if (v !== version(id)) return;
    void loadList().catch(() => {});
}

export function startEdit(id: string, m: Msg) {
    cancelReply(id);
    const was = state().editing;
    const saved = was?.conv === id ? was.saved : (state().drafts[id]?.text || '');
    set({ editing: { conv: id, seq: m.seq, saved } });
    setDraft(id, { text: m.text });
}
export function cancelEdit() {
    const e = state().editing;
    if (!e) return;
    set({ editing: null });
    setDraft(e.conv, { text: e.saved });
}
export async function saveEdit(text: string) {
    const e = state().editing;
    if (!e) return;
    const v = version(e.conv);
    try {
        const d = await post<{ message: Msg }>(path`/chat/api/c/${e.conv}/messages/${e.seq}/edit`, { text });
        if (v !== version(e.conv)) return;
        replaceMsg(e.conv, d.message);
        if (state().editing === e) cancelEdit();
        void loadList().catch(() => {});
    } catch (err) {
        if (v !== version(e.conv)) return;
        set({ notice: reason(err) });
    }
}
export async function recallMsg(id: string, seq: number) {
    const v = version(id);
    try {
        const d = await post<{ message: Msg }>(path`/chat/api/c/${id}/messages/${seq}/recall`);
        if (v !== version(id)) return;
        replaceMsg(id, d.message);
        const editing = state().editing;
        if (editing?.conv === id && editing.seq === seq) cancelEdit();
        void loadList().catch(() => {});
    } catch (err) {
        if (v !== version(id)) return;
        set({ notice: reason(err) });
    }
}

/** Hidden for this person only: off the list until someone writes again. */
export async function hideConv(id: string) {
    const v = version(id);
    await post(path`/chat/api/c/${id}/hide`);
    if (v !== version(id)) return;
    clearVersions.set(id, Symbol());
    const { [id]: _m, ...msgs } = state().msgs;
    const { [id]: _o, ...more } = state().more;
    set({ msgs, more, pending: state().pending.filter((p) => p.conv !== id), convs: state().convs.filter((c) => c.id !== id) });
    if (state().pins.includes(id)) togglePin(id);
    setDraft(id, NO_DRAFT);
    void loadList().catch(() => {});
}

// ---------- shot cards: asked for in batches, kept for the tab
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

// ---------- quick replies
let repliesAsked = false;
export function loadReplies(force = false) {
    if (repliesAsked && !force) return;
    const started = generation;
    repliesAsked = true;
    getJson<{ replies: string[] }>('/chat/api/quick-replies')
        .then((d) => { if (started === generation) set({ replies: d.replies }); },
            () => { if (started === generation) repliesAsked = false; });
}

// ---------- sending
let keys = 0;
const patch = (key: number, change: Partial<Pending>) => set({ pending: state().pending.map((p) => (p.key === key ? { ...p, ...change } : p)) });
// trying again: the "not sent" banner goes (it comes back if this try fails too)
export const retry = (p: Pending) => { set({ pending: state().pending.filter((x) => x.key !== p.key), notice: '' }); send(p.conv, p.text, p.file, p.shots, p.cid, p.mentions, { reply: p.reply, voice: p.voice }); };
/** Files whose sending the person stopped (by cid): the stop's own failure is not a "not sent" */
const stopped = new Set<string>();
/**
 * Stop a file while it uploads: the main process aborts it (site.cancel), the message goes, and its words go back into the box.
 * A file the site had already taken in full still arrives (it then shows as sent).
 */
export function cancelPending(p: Pending) {
    stopped.add(p.cid);
    void call('site.cancel', p.cid).catch(() => {});
    set({ pending: state().pending.filter((x) => x.key !== p.key) });
    if (p.text && !state().drafts[p.conv]?.text) setDraft(p.conv, { text: p.text, shots: p.shots });
}

export function discardPending(p: Pending) {
    const pending = state().pending.filter((x) => x.key !== p.key);
    set({ pending, ...(pending.some((x) => x.conv === p.conv && x.failed) ? {} : { notice: '' }) });
}
/** A message that did not go back into the box, to be changed: before anything typed there since */
export function editPending(p: Pending) {
    cancelEdit();
    const draft = state().drafts[p.conv] || NO_DRAFT;
    const shots = [...p.shots, ...draft.shots.filter((s) => !p.shots.some((x) => x.id === s.id))].slice(0, MAX_SHOTS);
    setDraft(p.conv, { text: [p.text, draft.text].filter(Boolean).join('\n'), file: p.file || draft.file, shots });
    if (p.reply) set({ replying: { ...state().replying, [p.conv]: p.reply } });
    discardPending(p);
}

/** randomUUID needs a secure page and a newer browser */
function newCid() {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The "connection lost" notice as last shown (a language switch since would not change what is on screen) */
let lostNotice = '';
/** extra: the message answered (reply), a voice message's length in ms (voice, with file the recording) */
export function send(id: string, text: string, file: File | null, shots: Shot[] = [], cid = newCid(), mentions: string[] = [], extra: { reply?: Reply | null; voice?: number } = {}) {
    const reply = extra.reply || null;
    const voice = extra.voice && file ? extra.voice : 0;
    const key = (keys += 1);
    const v = version(id);
    const started = generation;
    // the newest message loaded when it was sent (none loaded yet: unknown, so no older message is taken for this one)
    const loaded = state().msgs[id];
    const after = loaded ? loaded.reduce((n, m) => Math.max(n, m.seq), 0) : undefined;
    const pending: Pending = {
        after, key, conv: id, at: new Date().toISOString(), text, file, shots,
        progress: 0, failed: false, cid, mentions, reply, ...(voice ? { voice } : {})
    };
    set({ pending: [...state().pending, pending], toEnd: state().toEnd + 1 });
    const sent = (msg: Msg) => {
        const list = state().msgs[id] || [];
        // one got through: the connection is back (the very words shown then, in whatever language they were shown)
        if (lostNotice && state().notice === lostNotice) set({ notice: '' });
        set({ pending: state().pending.filter((p) => p.key !== key), msgs: { ...state().msgs, [id]: insertSent(list, msg) } });
        void loadList().catch(() => {});
    };
    const refused = (error: string) => {
        if (id === state().current) set({ notice: errorText(error) });
        set({ pending: state().pending.filter((p) => p.key !== key) });
        if ((text || shots.length) && !state().drafts[id]?.text) setDraft(id, { text, shots });
    };
    const lost = () => {
        patch(key, { failed: true });
        lostNotice = t('chat.store.connectionLostTheMessageWas');
        if (id === state().current) set({ notice: lostNotice });
    };
    const done = (status: number, d: SendAnswer | null) => {
        if (started !== generation) return;
        if (stopped.delete(cid) && !((status === 201 || status === 200) && d?.message)) return;
        if (v !== version(id)) { void poll(); return; }
        if ((status === 201 || status === 200) && d?.message) { sent(d.message); return; }
        if (status === 401) {
            if (text && !state().drafts[id]?.text) setDraft(id, { text });
            patch(key, { failed: true });
            return;
        }
        // no access any more: trying again is no use, the text goes back into the box
        if (status === 404 || status === 403) { refused(d?.error || ''); return; }
        if (status === 0) { lost(); return; }
        if (id === state().current) set({ notice: bridgeWords(d) || errorText(d?.error || '') });
        patch(key, { failed: true });
    };
    const thrown = (e: unknown) => {
        if (started !== generation) return;
        const x = (e || {}) as SendAnswer;
        if (x.code === 'unknown-channel') { if (id === state().current) set({ notice: w().fileNeedsUpdate }); patch(key, { failed: true }); return; }
        done(typeof x.status === 'number' ? x.status : 0, x);
    };
    const cancelled = () => v !== version(id) || stopped.has(cid);
    void submitMessage(pending, cancelled, progress => patch(key, { progress }))
        .then(({ status, data }) => done(status, data), thrown);
}

/**
 * A file sent by the main process itself: picked there (chat.sendFile), or a picture of Studio's window (chat.studioShot).
 * The message joins the list when it is in; a failure says the main process's words
 */
const sendingBy = new Set<string>();
export async function sendBy(id: string, channel: 'chat.sendFile' | 'chat.studioShot', extra?: { token: string }) {
    // one picked file or screenshot at a time per conversation: a second click would send it twice
    if (sendingBy.has(id)) return;
    const started = generation;
    sendingBy.add(id);
    const cid = newCid();
    const v = version(id);
    try {
        const d = await call<{ cancelled?: boolean; message?: Msg }>(channel, id, cid, ...(extra ? [extra] : []));
        if (v !== version(id)) return;
        if (d?.message) {
            const list = state().msgs[id] || [];
            const msg = d.message;
            set({ msgs: { ...state().msgs, [id]: insertSent(list, msg) }, toEnd: state().toEnd + 1 });
            void loadList().catch(() => {});
        }
    } catch (e) {
        if (v !== version(id)) return;
        if (id === state().current) set({ notice: bridgeWords(e as { zh?: string; en?: string }) || errorText(String((e as { message?: string })?.message || '')) });
    } finally {
        if (started === generation) sendingBy.delete(id);
    }
}

/** A Studio screenshot to look at before it is sent (chat.studioShot { preview }); null when it could not be taken (said) */
export type ShotPreview = { token: string; preview: string; name: string; size: number };
export async function previewStudioShot(id: string): Promise<ShotPreview | null> {
    const v = version(id);
    try {
        const d = await call<ShotPreview>('chat.studioShot', id, '', { preview: true });
        if (v !== version(id)) return null;
        return d?.token && d.preview ? d : null;
    } catch (e) {
        if (v !== version(id)) return null;
        if (id === state().current) set({ notice: bridgeWords(e as { zh?: string; en?: string }) || errorText(String((e as { message?: string })?.message || '')) });
        return null;
    }
}

/** The main process's own words for a failure ({ zh, en } and what to do next), in the window's language */
function bridgeWords(d: { zh?: string; en?: string; hint?: { zh?: string; en?: string } } | null) {
    if (!d) return '';
    const zh = getLang() === 'zh';
    const said = (zh ? d.zh : d.en) || d.zh || d.en || '';
    const hint = d.hint ? (zh ? d.hint.zh : d.hint.en) || '' : '';
    return [said, hint].filter(Boolean).join(' ');
}

export const sendTyping = (id: string, on: boolean) => {
    if (!liveSend('chat.typing', { id, on })) void post(path`/chat/api/c/${id}/typing`, { on: on ? '1' : '0' }).catch(() => {});
};
