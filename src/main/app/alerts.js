// @ts-check
'use strict';

// Live hints from the site → the window, the unread count (taskbar, tray) and desktop notifications; the chat list and
// messages pushed to the window when a chat changes

const { app, Notification, nativeImage } = require('electron');
const { badgeText, validId } = require('../shared/rules');
const { sortConversations } = require('../chat/chatcache');
const { str } = require('../shared/helpers');
const { keepNote } = require('./notes');

/** A conversation's changes coming fast (many messages a second) are fetched once they pause this long */
const CHAT_SETTLE_MS = 300;

function createAlerts(ctx) {
    const { api, settings, teamNow, chatCache, send, T, icon, notifyOn } = ctx;
    let unread = 0;
    let generation = 0;

    // ---------- Live hints → the window, the unread count, notifications ----------
    let unreadTimer = null;
    let noticeTimer = null;
    function liveEvent(event, data) {
        send('live', { event, data });
        if (event === 'now') teamNow.event(data);
        // someone @mentioned this person: 'chat-mention' { id, seq, from } (the window marks the conversation); the taskbar
        // flashes when the person is not reading that chat
        if (event === 'chat.mention' && validId(String(data.id || ''))) {
            const seq = Number(data.seq);
            send('chat-mention', { id: String(data.id), seq: Number.isSafeInteger(seq) ? seq : 0, from: validId(String(data.from || '')) ? String(data.from) : '', fromName: str(data.fromName || data.name || '', 60) });
            if (ctx.win && !ctx.win.isDestroyed() && !lookingAt('chats', String(data.id))) ctx.win.flashFrame(true);
        }
        if (event === 'chat' && data.typing === undefined) {
            clearTimeout(unreadTimer);
            unreadTimer = setTimeout(() => checkUnread({ tell: data.id }), 400);
            if (validId(String(data.id || ''))) chatSoon(String(data.id));
        }
        if (event === 'open') checkUnread();
        if (event === 'notice' && !data.read && !data.change) {
            clearTimeout(noticeTimer);
            noticeTimer = setTimeout(() => tellNotice(), 600);
        }
    }

    /** Unread chat messages (/chat/api/unread) on the taskbar and the tray; a notification for a new one when not looking */
    async function checkUnread({ tell = '' } = {}) {
        const a = api.account();
        if (!a || a.status !== 'active') return;
        const started = generation;
        let n;
        try {
            n = Number((await api.get('/chat/api/unread')).total) || 0;
        } catch (_) {
            return;
        }
        if (started !== generation) return;
        const grew = n > unread;
        setUnread(n);
        if (tell && grew && notifyOn() && !lookingAt('chats', tell)) tellMessage(tell).catch(() => {});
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
    let chatBusy = null;
    async function chatChanged(id) {
        const a = api.account();
        if (!a || a.status !== 'active') return;
        // still the same person signed in (an answer coming after a sign-out is not written back to the copy)
        const started = generation;
        const same = () => generation === started && api.account()?.id === a.id;
        if (!chatBusy) {
            chatBusy = api.get('/chat/api/conversations').then((out) => {
                if (!same()) return;
                chatCache.putList(a.id, out);
                send('chat-list', { conversations: sortConversations(out.conversations || [], pins()) });
            }).catch(() => { /* the window loads the list itself */ }).finally(() => { if (same()) chatBusy = null; });
        }
        const have = chatCache.messages(a.id, id);
        const after = have.length ? Number(have[have.length - 1].seq) || 0 : 0;
        const out = await api.get(`/chat/api/c/${encodeURIComponent(id)}/messages${after ? `?after=${after}` : ''}`);
        if (!same()) return;
        chatCache.putMessages(a.id, id, out);
        send('chat-messages', { id, messages: Array.isArray(out.messages) ? out.messages : [], after });
        await chatBusy;
    }
    const pins = () => { const a = api.account(); const v = a ? settings.get(`pins:${a.id}`, []) : []; return Array.isArray(v) ? v.filter((x) => validId(String(x))).slice(0, 50) : []; };

    async function tellMessage(id) {
        const started = generation;
        const list = (await api.get('/chat/api/conversations')).conversations || [];
        if (started !== generation) return;
        const c = list.find((x) => x.id === id);
        if (!c || !c.unread || !Notification.isSupported()) return;
        const last = c.last || {};
        const text = last.text || (last.file ? `[${T().file}] ${typeof last.file === 'string' ? last.file : last.file.name || ''}` : T().newMessage);
        const n = keepNote(new Notification({ title: c.title || T().newMessage, body: `${last.fromName && c.type === 'project' ? `${last.fromName}: ` : ''}${text}`.slice(0, 200), icon: icon() }));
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
        clearTimeout(unreadTimer);
        clearTimeout(noticeTimer);
        for (const timer of chatTimers.values()) clearTimeout(timer);
        chatTimers.clear();
        chatBusy = null;
        setViewing({ screen: '', id: '' });
        setUnread(0);
    }

    return { liveEvent, checkUnread, setUnread, resetAlerts, pins, setViewing, unreadNow: () => unread };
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
