// @ts-check
'use strict';

// Live hints from the site → the window, the unread count (taskbar, tray) and desktop notifications; the chat list and
// messages pushed to the window when a chat changes

const { app, Notification, nativeImage } = require('electron');
const { badgeText, validId } = require('../shared/rules');
const { sortConversations } = require('../chat/chatcache');
const { noteFileLimit } = require('../chat/chatform');
const { str } = require('../shared/helpers');
const { keepNote, closeNotes } = require('./notes');

/** A conversation's changes coming fast (many messages a second) are fetched once they pause this long */
const CHAT_SETTLE_MS = 300;
/** A changed message that could not be read is asked for again after this long, this many times in all */
const CHANGE_AGAIN_MS = 5000;
const CHANGE_TRIES = 3;
/** Its author can edit or recall a message for this long (the site's rule) */
const CHANGE_MS = 10 * 60e3;
/** After the connection was away, at most this many conversations are read again for what happened meanwhile */
const CATCH_UP = 20;
/** More chats than this with something new in one list are told in one notification */
const MAX_TOASTS = 2;

/** The site's own notices hold the same lines twice, first in Chinese and then in English: the lines in this language */
function ownLines(text, english) {
    const lines = String(text || '').split('\n');
    if (lines.length < 2) return lines[0];
    const half = Math.ceil(lines.length / 2);
    return (english ? lines.slice(half) : lines.slice(0, half)).join(' ');
}

function createAlerts(ctx) {
    const { api, settings, teamNow, chatCache, send, T, icon, notifyOn } = ctx;
    let unread = 0;
    let generation = 0;

    // ---------- Live hints → the window, the unread count, notifications ----------
    let listTimer = null;
    let fetchingList = false;
    let listChanged = false;
    // Before the first snapshot, only alert for chats that received a live hint.
    const incoming = new Set();
    const latest = new Map();
    // groups this person is out of: a late answer about one is not kept
    const left = new Set();
    let initialized = false;
    // the live connection came back: what was missed is looked for once the list is there
    let reopened = false;
    let noticeTimer = null;
    /** Who wrote, by what is known of that chat here: '' while the chat is new to this PC */
    function nameIn(id, who) {
        const a = api.account();
        const c = a && chatCache.list(a.id).find((x) => x.id === id);
        return str((c?.members || []).find((m) => m.id === who)?.name || '', 60);
    }
    // mentions that wait for the list, which names the people of a chat that is new here
    let unnamed = [];
    function tellUnnamed() {
        const list = unnamed;
        unnamed = [];
        for (const m of list) send('chat-mention', { ...m, fromName: nameIn(m.id, m.from) });
    }
    function liveEvent(event, data) {
        send('live', { event, data });
        if (event === 'now') teamNow.event(data);
        // someone @mentioned this person (the site says { id, seq, from }): 'chat-mention' { id, seq, from, fromName }, the window
        // marks the conversation and says who; the taskbar flashes when the person is not reading that chat
        if (event === 'chat.mention' && validId(String(data.id || ''))) {
            const seq = Number(data.seq);
            const from = validId(String(data.from || '')) ? String(data.from) : '';
            const m = { id: String(data.id), seq: Number.isSafeInteger(seq) ? seq : 0, from, fromName: str(data.fromName || data.name || '', 60) || nameIn(String(data.id), from) };
            if (m.fromName || !from) send('chat-mention', m);
            else { unnamed.push(m); scheduleList(); }
            if (ctx.win && !ctx.win.isDestroyed() && !lookingAt('chats', String(data.id))) ctx.win.flashFrame(true);
        }
        if (event === 'chat' && data.typing === undefined) {
            const id = String(data.id || '');
            const seq = Number(data.seq);
            if (validId(id) && data.gone === true) leftChat(id);
            else if (validId(id)) {
                left.delete(id);
                if (!initialized && !data.change) incoming.add(id);
                // edited, recalled, a reaction: that message is read again (asking for newer ones would not bring it)
                if (data.change === 'delete') deleted(id, seq);
                else if (data.change && Number.isSafeInteger(seq) && seq > 0) changeSoon(id, seq);
                else chatSoon(id);
            }
            scheduleList();
        }
        if (event === 'open') { reopened = true; scheduleList(); }
        if (event === 'notice' && !data.read && !data.change) {
            clearTimeout(noticeTimer);
            noticeTimer = setTimeout(() => tellNotice(), 600);
        }
    }

    /** Badge refreshes can race a live event. The total cannot identify a new message. */
    async function checkUnread() {
        const a = api.account();
        if (!a || a.status !== 'active') return;
        const started = generation;
        let n;
        try {
            n = Number((await api.get('/chat/api/unread')).total) || 0;
        } catch (_) {
            return;
        }
        if (started !== generation || api.account()?.id !== a.id) return;
        // The periodic badge check also covers a lost socket while another screen is open.
        if (!initialized || n > unread) scheduleList();
        setUnread(n);
    }

    /** What the window shows now (app.setLast): no notification for the chat the person is reading */
    let viewing = { screen: '', id: '' };
    const looking = () => Boolean(ctx.win && !ctx.win.isDestroyed() && ctx.win.isVisible() && ctx.win.isFocused() && !ctx.win.isMinimized());
    const lookingAt = (screen, id) => looking() && viewing.screen === screen && (!id || viewing.id === id);

    /**
     * A chat changed (live { event: 'chat', data: { id } }): the list again (pinned first, then the newest), and the new
     * messages of that conversation, at once, so the window never waits for its own fetch: 'chat-list' { conversations }
     * and 'chat-messages' { id, messages } (after the newest one the app has; the whole newest page when it has none)
     */
    const chatTimers = new Map();
    function chatSoon(id) {
        clearTimeout(chatTimers.get(id));
        const t = setTimeout(() => { chatTimers.delete(id); chatChanged(id).catch(() => {}); }, CHAT_SETTLE_MS);
        if (t.unref) t.unref();
        chatTimers.set(id, t);
    }
    /** One message changed (live { id, seq, change }): read again, for the copy kept here and for the window */
    const changeTimers = new Map();
    function changeSoon(id, seq, tries = 1) {
        const key = `${id}:${seq}`;
        clearTimeout(changeTimers.get(key)?.timer);
        const timer = setTimeout(() => { changeTimers.delete(key); messageChanged(id, seq, tries).catch(() => {}); }, tries > 1 ? CHANGE_AGAIN_MS : CHAT_SETTLE_MS);
        if (timer.unref) timer.unref();
        changeTimers.set(key, { id, timer });
    }
    /** Deleted for everyone: there is nothing to read again. The window hears it by the live event itself, the list comes next */
    function deleted(id, seq) {
        const a = api.account();
        if (!a || !Number.isSafeInteger(seq) || seq <= 0) return;
        const key = `${id}:${seq}`;
        clearTimeout(changeTimers.get(key)?.timer);
        changeTimers.delete(key);
        chatCache.dropMessages(a.id, id, [seq]);
        closeNotes(key);
    }
    async function messageChanged(id, seq, tries) {
        const a = api.account();
        if (!a || a.status !== 'active') return;
        const started = generation;
        const same = () => generation === started && api.account()?.id === a.id && !left.has(id);
        let message;
        try {
            ({ message } = await api.get(`/chat/api/c/${encodeURIComponent(id)}/messages/${seq}`));
        } catch (e) {
            // not there for this person: nothing to renew. No answer: once more, or a recalled message would stay in the copy
            if (same() && ![403, 404].includes(e.status) && tries < CHANGE_TRIES) changeSoon(id, seq, tries + 1);
            return;
        }
        if (!message || !same()) return;
        await chatCache.ready(a.id);
        if (same()) renewed(a.id, id, [message]);
    }
    /** Changed messages, in the copy kept here and in the window: 'chat-messages' { id, messages, changed: true } */
    function renewed(accountId, id, messages) {
        chatCache.renewMessages(accountId, id, messages);
        send('chat-messages', { id, messages, changed: true });
    }
    /**
     * The live connection was away: what happened meanwhile is not told again. Read again, one after the other: the chats
     * whose newest message is young enough to have been changed (and the one on the screen), and those with new messages
     */
    async function catchUp() {
        const a = api.account();
        if (!a || a.status !== 'active') return;
        const started = generation;
        const same = () => generation === started && api.account()?.id === a.id;
        await chatCache.ready(a.id);
        if (!same()) return;
        const have = chatCache.newest(a.id);
        const open = viewing.screen === 'chats' ? viewing.id : '';
        const young = have.length ? have[0].at - CHANGE_MS : 0;
        const look = have.filter((c) => c.id === open || c.at >= young || (latest.get(c.id) ?? 0) > c.seq)
            .sort((x, y) => Number(y.id === open) - Number(x.id === open)).slice(0, CATCH_UP);
        for (const c of look) {
            try {
                if (c.id === open || c.at >= young) {
                    const out = await api.get(`/chat/api/c/${encodeURIComponent(c.id)}/messages?before=${c.seq + 1}`);
                    if (!same()) return;
                    if (!left.has(c.id) && Array.isArray(out.messages) && out.messages.length) renewed(a.id, c.id, out.messages);
                }
                if ((latest.get(c.id) ?? 0) > c.seq && !left.has(c.id)) await chatChanged(c.id);
            } catch (e) {
                // away again: the next connection starts over
                if (!e.status) return;
            }
            if (!same()) return;
        }
    }
    /** Removed from a group (chat { id, gone: true }): its messages are not asked for (the site refuses) and its copy goes */
    function leftChat(id) {
        left.add(id);
        clearTimeout(chatTimers.get(id));
        chatTimers.delete(id);
        for (const [key, t] of changeTimers) if (t.id === id) { clearTimeout(t.timer); changeTimers.delete(key); }
        incoming.delete(id);
        latest.delete(id);
        const a = api.account();
        if (a) chatCache.remove(a.id, id).catch(() => {});
    }
    // One list for every chat in the burst. Keep fetching during continuous traffic.
    function scheduleList() {
        if (fetchingList) { listChanged = true; return; }
        if (listTimer) return;
        listTimer = setTimeout(() => {
            listTimer = null;
            const started = generation;
            fetchingList = true;
            refreshList().catch(() => { /* the next poll can recover */ }).finally(() => {
                if (started !== generation) return;
                tellUnnamed();
                fetchingList = false;
                if (listChanged) scheduleList();
                listChanged = false;
            });
        }, CHAT_SETTLE_MS);
    }
    async function refreshList() {
        const a = api.account();
        if (!a || a.status !== 'active') return;
        const started = generation;
        const session = api.sessionSignal?.();
        const out = await api.get('/chat/api/conversations');
        if (started !== generation || api.account()?.id !== a.id) return;
        noteFileLimit(session, out);
        observeChats(a.id, out);
        chatCache.putList(a.id, out);
        send('chat-list', { conversations: sortConversations(out.conversations || [], pins()), maxAttachmentBytes: out.maxAttachmentBytes });
        if (reopened) { reopened = false; catchUp().catch(() => { /* the next connection */ }); }
    }
    async function chatChanged(id) {
        const a = api.account();
        if (!a || a.status !== 'active') return;
        // still the same person signed in (an answer coming after a sign-out is not written back to the copy)
        const started = generation;
        const same = () => generation === started && api.account()?.id === a.id;
        const have = chatCache.messages(a.id, id);
        const after = have.length ? Number(have[have.length - 1].seq) || 0 : 0;
        const out = await api.get(`/chat/api/c/${encodeURIComponent(id)}/messages${after ? `?after=${after}` : ''}`);
        if (!same() || left.has(id)) return;
        chatCache.putMessages(a.id, id, out);
        send('chat-messages', { id, messages: Array.isArray(out.messages) ? out.messages : [], after });
    }
    const pins = () => { const a = api.account(); const v = a ? settings.get(`pins:${a.id}`, []) : []; return Array.isArray(v) ? v.filter((x) => validId(String(x))).slice(0, 50) : []; };

    // Live updates and the window's fallback polls can arrive in either order. Record even
    // read or muted messages so a receipt, edit or delayed response cannot replay them.
    function observeChats(accountId, out) {
        const account = api.account();
        if (account?.status !== 'active' || account.id !== accountId || !Array.isArray(out.conversations)) return;
        const fresh = [];
        for (const c of out.conversations) {
            for (const gone of Array.isArray(c.deleted) ? c.deleted : []) closeNotes(`${c.id}:${gone}`);
            const seq = Number(c.last?.seq ?? c.seq);
            if (!validId(c.id) || !Number.isSafeInteger(seq) || seq < 0) continue;
            const previous = latest.get(c.id);
            if (previous !== undefined && seq <= previous) continue;
            latest.set(c.id, seq);
            if (!initialized && !incoming.has(c.id)) continue;
            if (!c.unread || !c.last || c.last.from === accountId || c.last.recalled) continue;
            if (!notifyOn() || lookingAt('chats', c.id) || !Notification.isSupported()) continue;
            fresh.push(c);
        }
        // many at once (this PC slept, the site was away): one notification for all of them
        const together = fresh.length > MAX_TOASTS || (reopened && fresh.length > 1);
        for (const list of together ? [fresh] : fresh.map((c) => [c])) {
            // A native notification error must not interrupt chat delivery.
            try { tellMessages(list); } catch (error) { ctx.log?.write('notification', error); }
        }
        initialized = true;
        incoming.clear();
        if (typeof out.total === 'number') setUnread(out.total);
    }

    /** What a chat's newest message says, in the window's language */
    function wordsOf({ last, type }) {
        if (last.system) return ownLines(last.text, ctx.lang() === 'en') || T().newNotice;
        const file = typeof last.file === 'string' ? last.file : last.file?.name || '';
        // no words, no file: only a shot's card, or a message this site cannot open now
        const text = last.voice ? T().voice : last.text || (file ? `[${T().file}] ${file}` : last.unreadable ? T().newMessage : T().shot);
        return `${last.fromName && (type === 'project' || type === 'group') ? `${last.fromName}: ` : ''}${text}`;
    }
    /** One chat's new message, or one notification for several chats (a click opens the list then) */
    function tellMessages(list) {
        const started = generation;
        const [first] = list;
        const one = list.length === 1;
        const title = one ? first.title || T().newMessage : T().newInChats(list.length);
        const body = one ? wordsOf(first) : list.map((c) => c.title).filter(Boolean).join(T().comma);
        const id = one ? first.id : '';
        const n = keepNote(new Notification({ title, body: body.slice(0, 200), icon: icon() }), one ? `${id}:${first.last.seq}` : '');
        n.on('failed', (_event, error) => ctx.log?.write('notification', error));
        n.on('click', () => { if (started !== generation) return; ctx.show(); send('open', { screen: 'chats', id }); });
        n.show();
    }

    async function tellNotice() {
        if (!notifyOn() || (ctx.win && ctx.win.isVisible() && ctx.win.isFocused()) || !Notification.isSupported()) return;
        try {
            const started = generation;
            const out = await api.get('/notices/api?limit=1');
            if (started !== generation) return;
            const item = (out.items || [])[0];
            if (!item || item.read) return;
            const n = keepNote(new Notification({ title: T().newNotice, body: [item.text, item.projectTitle].filter(Boolean).join(' · ').slice(0, 200), icon: icon() }));
            n.on('click', () => { if (started !== generation) return; ctx.show(); send('open', { screen: 'notices' }); });
            n.show();
        } catch (_) { /* the window shows it anyway */ }
    }

    let shownUnread = -1;
    function setUnread(n, again = false) {
        const before = shownUnread;
        unread = n;
        send('unread', { total: n });
        if (!ctx.win || ctx.win.isDestroyed()) return;
        if (n === before && !again) return;
        shownUnread = n;
        const text = badgeText(n);
        if (process.platform === 'win32') {
            ctx.win.setOverlayIcon(n ? badgeImage(text) : null, n ? T().unread(n) : '');
            if (n > before && !ctx.win.isFocused()) ctx.win.flashFrame(true);
        } else {
            app.setBadgeCount(n);
        }
        if (ctx.tray) { ctx.tray.setToolTip(n ? `Ybtianke · ${T().unread(n)}` : 'Ybtianke'); ctx.refreshTray(); }
    }

    /** A small red circle with the count, for the taskbar (drawn as pixels: nativeImage cannot read SVG) */
    function badgeImage(text) {
        return nativeImage.createFromBitmap(badgePixels(text), { width: BADGE, height: BADGE });
    }

    /** What the window shows now (app.setLast; signed out: nothing) */
    const setViewing = (v) => { viewing = v; };

    function resetAlerts() {
        generation++;
        clearTimeout(listTimer);
        listTimer = null;
        fetchingList = false;
        listChanged = false;
        latest.clear();
        left.clear();
        incoming.clear();
        initialized = false;
        reopened = false;
        unnamed = [];
        clearTimeout(noticeTimer);
        for (const timer of chatTimers.values()) clearTimeout(timer);
        chatTimers.clear();
        for (const { timer } of changeTimers.values()) clearTimeout(timer);
        changeTimers.clear();
        setViewing({ screen: '', id: '' });
        setUnread(0);
    }

    return { liveEvent, observeChats, checkUnread, setUnread, resetAlerts, pins, setViewing, unreadNow: () => unread };
}

// 3×5 digits (and +) for the badge: each row is 3 bits, the left one first
const GLYPHS = {
    0: [7, 5, 5, 5, 7], 1: [2, 6, 2, 2, 7], 2: [7, 1, 7, 4, 7], 3: [7, 1, 7, 1, 7], 4: [5, 5, 7, 1, 1],
    5: [7, 4, 7, 1, 7], 6: [7, 4, 7, 5, 7], 7: [7, 1, 1, 1, 1], 8: [7, 5, 7, 5, 7], 9: [7, 5, 7, 1, 7], '+': [0, 2, 7, 2, 0]
};
const BADGE = 32;
/** The badge as BGRA pixels (BADGE × BADGE): a red circle, the text in white, centred */
function badgePixels(text) {
    const px = Buffer.alloc(BADGE * BADGE * 4);
    const put = (x, y, [b, g, r]) => { const i = (y * BADGE + x) * 4; px[i] = b; px[i + 1] = g; px[i + 2] = r; px[i + 3] = 255; };
    const c = (BADGE - 1) / 2;
    for (let y = 0; y < BADGE; y++) for (let x = 0; x < BADGE; x++) if ((x - c) ** 2 + (y - c) ** 2 <= (c + 0.5) ** 2) put(x, y, [0x4d, 0x48, 0xe5]);
    const chars = [...String(text)].filter((ch) => GLYPHS[ch]);
    const scale = chars.length > 2 ? 2 : 3;
    const gap = scale > 2 ? 2 : 1;
    const width = chars.length * 3 * scale + Math.max(0, chars.length - 1) * gap;
    let left = Math.round((BADGE - width) / 2);
    const top = Math.round((BADGE - 5 * scale) / 2);
    for (const ch of chars) {
        GLYPHS[ch].forEach((row, gy) => {
            for (let gx = 0; gx < 3; gx++) {
                if (!(row & (4 >> gx))) continue;
                for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) put(left + gx * scale + dx, top + gy * scale + dy, [255, 255, 255]);
            }
        });
        left += 3 * scale + gap;
    }
    return px;
}

module.exports = { createAlerts, badgePixels };
