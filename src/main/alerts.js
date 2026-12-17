'use strict';

// Live hints from the site → the window, the unread count (taskbar, tray) and desktop notifications; the chat list and
// messages pushed to the window when a chat changes

const { app, Notification, nativeImage } = require('electron');
const { badgeText, validId } = require('../rules');
const { sortConversations } = require('./chatcache');
const { str } = require('./helpers');

function createAlerts(ctx) {
    const { api, settings, teamNow, chatCache, send, T, icon, notifyOn } = ctx;
    let unread = 0;
    let lastUnread = 0;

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
            if (validId(String(data.id || ''))) chatChanged(String(data.id)).catch(() => {});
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
        let n;
        try {
            n = Number((await api.get('/chat/api/unread')).total) || 0;
        } catch (_) {
            return;
        }
        const grew = n > lastUnread;
        lastUnread = n;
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
    let chatBusy = null;
    async function chatChanged(id) {
        const a = api.account();
        if (!a || a.status !== 'active') return;
        if (!chatBusy) {
            chatBusy = api.get('/chat/api/conversations').then((out) => {
                chatCache.putList(a.id, out);
                send('chat-list', { conversations: sortConversations(out.conversations || [], pins()) });
            }).finally(() => { chatBusy = null; });
        }
        const have = chatCache.messages(a.id, id);
        const after = have.length ? Number(have[have.length - 1].seq) || 0 : 0;
        const out = await api.get(`/chat/api/c/${encodeURIComponent(id)}/messages${after ? `?after=${after}` : ''}`);
        chatCache.putMessages(a.id, id, out);
        send('chat-messages', { id, messages: Array.isArray(out.messages) ? out.messages : [], after });
        await chatBusy;
    }
    const pins = () => { const a = api.account(); const v = a ? settings.get(`pins:${a.id}`, []) : []; return Array.isArray(v) ? v.filter((x) => validId(String(x))).slice(0, 50) : []; };

    async function tellMessage(id) {
        const list = (await api.get('/chat/api/conversations')).conversations || [];
        const c = list.find((x) => x.id === id);
        if (!c || !c.unread || !Notification.isSupported()) return;
        const last = c.last || {};
        const text = last.text || (last.file ? `[${T().file}] ${typeof last.file === 'string' ? last.file : last.file.name || ''}` : T().newMessage);
        const n = new Notification({ title: c.title || T().newMessage, body: `${last.fromName && c.type === 'project' ? `${last.fromName}: ` : ''}${text}`.slice(0, 200), icon: icon() });
        n.on('click', () => { ctx.show(); send('open', { screen: 'chats', id }); });
        n.show();
    }

    async function tellNotice() {
        if (!notifyOn() || (ctx.win && ctx.win.isVisible() && ctx.win.isFocused()) || !Notification.isSupported()) return;
        try {
            const out = await api.get('/notices/api?limit=1');
            const item = (out.items || [])[0];
            if (!item || item.read) return;
            const n = new Notification({ title: T().newNotice, body: [item.text, item.projectTitle].filter(Boolean).join(' · ').slice(0, 200), icon: icon() });
            n.on('click', () => { ctx.show(); send('open', { screen: 'notices' }); });
            n.show();
        } catch (_) { /* the window shows it anyway */ }
    }

    function setUnread(n) {
        unread = n;
        send('unread', { total: n });
        if (!ctx.win || ctx.win.isDestroyed()) return;
        const text = badgeText(n);
        if (process.platform === 'win32') {
            ctx.win.setOverlayIcon(n ? badgeImage(text) : null, n ? T().unread(n) : '');
            if (n && !ctx.win.isFocused()) ctx.win.flashFrame(true);
        } else {
            app.setBadgeCount(n);
        }
        if (ctx.tray) { ctx.tray.setToolTip(n ? `Model3D · ${T().unread(n)}` : 'Model3D'); ctx.refreshTray(); }
    }

    /** A small red circle with the count, for the taskbar */
    function badgeImage(text) {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="15" fill="#e5484d"/><text x="16" y="21" font-family="Segoe UI,Arial" font-size="${text.length > 2 ? 12 : 16}" font-weight="700" fill="#fff" text-anchor="middle">${text}</text></svg>`;
        return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
    }

    /** What the window shows now (app.setLast; signed out: nothing) */
    const setViewing = (v) => { viewing = v; };

    return { liveEvent, checkUnread, setUnread, pins, setViewing, unreadNow: () => unread };
}

module.exports = { createAlerts };
