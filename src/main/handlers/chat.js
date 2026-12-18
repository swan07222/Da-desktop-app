'use strict';

// The window asks: chat.*, notices.* and meet.available

const fs = require('fs');
const path = require('path');
const { desktopCapturer } = require('electron');
const { validId } = require('../shared/rules');
const { ApiError } = require('../net/api');
const { safeName } = require('../transfers/files');
const { sortConversations } = require('../chat/chatcache');
const { chatDataForm, CHAT_FILE_MAX } = require('../chat/chatform');
const { fileForm } = require('../shared/helpers');

const IMAGE_MAX = 8 * 1024 * 1024;

module.exports = (ctx) => {
    const { api, settings, live, chatCache, send, pins, checkUnread, pickFile, startDownload, need, str, said } = ctx;
    return {
        /**
         * The conversations, pinned first (in pin order, each { pinned }), then the newest message first. When the site cannot
         * be reached: the copy kept here, with { cached: true }
         */
        'chat.list': async () => {
            const a = api.account();
            try {
                const out = await api.get('/chat/api/conversations');
                if (a) chatCache.putList(a.id, out);
                return { ...out, conversations: sortConversations(out.conversations || [], pins()) };
            } catch (e) {
                if (!(a && e instanceof ApiError && e.status === 0 && e.code === 'network')) throw e;
                return { ok: true, cached: true, conversations: sortConversations(chatCache.list(a.id), pins()) };
            }
        },
        'chat.messages': async (id, q) => {
            need(validId(id));
            const query = q && typeof q === 'object' ? (Number(q.after) > 0 ? `?after=${Math.floor(q.after)}` : Number(q.before) > 0 ? `?before=${Math.floor(q.before)}` : '') : '';
            const a = api.account();
            try {
                const out = await api.get(`/chat/api/c/${encodeURIComponent(id)}/messages${query}`);
                if (a) chatCache.putMessages(a.id, id, out);
                return out;
            } catch (e) {
                if (!(a && !query && e instanceof ApiError && e.status === 0 && e.code === 'network')) throw e;
                return { ok: true, cached: true, messages: chatCache.messages(a.id, id) };
            }
        },
        /** Pin a conversation to the top (on) or not: the pins, in order (kept on this PC, per account) */
        'chat.pin': (id, on) => {
            need(validId(id));
            const a = api.account();
            need(a, 'sign in first');
            const list = pins().filter((x) => x !== id);
            if (on) list.unshift(id);
            settings.set(`pins:${a.id}`, list.slice(0, 50));
            return pins();
        },
        /**
         * "Send Studio screenshot": a picture of Blender's window (Model3D Studio), sent as an image into the conversation.
         * 404 'no-studio-window' when Blender's window is not there (or minimised)
         */
        'chat.studioShot': async (id, cid) => {
            need(validId(id) && validId(cid || 'x'));
            const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1920, height: 1200 }, fetchWindowIcons: false });
            const src = sources.find((x) => /blender|model3d studio/i.test(x.name) && !x.thumbnail.isEmpty());
            if (!src) throw said(404, 'no-studio-window', '找不到 Studio 的窗口：请先打开 Studio（不要最小化）。', 'Studio\'s window is not there: open Studio first (not minimised).');
            const png = src.thumbnail.toPNG();
            const name = `studio-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.png`;
            send('chat-file', { id, cid, name, size: png.length });
            const form = new FormData();
            if (cid) form.append('cid', cid);
            form.append('file', new Blob([png], { type: 'image/png' }), name);
            return api.call('POST', `/chat/api/c/${encodeURIComponent(id)}/messages`, form, { timeoutMs: 5 * 60e3 });
        },
        /**
         * Are meetings there on this site (a meeting server is set up)? false hides Meetings. The site's flag
         * (GET /api/v1/app/features { meetings }) when it has one, else what its meeting rooms say ({ enabled })
         */
        'meet.available': async () => {
            if (!api.signedIn()) return false;
            try {
                const f = await api.get('/api/v1/app/features');
                if (f && typeof f.meetings === 'boolean') return f.meetings;
            } catch (e) { if (!(e instanceof ApiError) || (e.status !== 404 && e.status !== 403)) throw e; }
            try { const r = await api.get('/meet/api/rooms'); return !(r && r.enabled === false); } catch (e) {
                if (e instanceof ApiError && [403, 404, 501, 503].includes(e.status)) return false;
                throw e;
            }
        },
        /** mentions: the account ids @mentioned in the text (at most 20; the site keeps only people in the conversation) */
        'chat.send': (id, text, cid, mentions) => {
            need(validId(id) && typeof text === 'string' && text.trim() && validId(cid || 'x'));
            need(mentions === undefined || mentions === null || (Array.isArray(mentions) && mentions.length <= 20 && mentions.every((x) => validId(String(x)))));
            const m = Array.isArray(mentions) && mentions.length ? { mentions: [...new Set(mentions.map(String))] } : {};
            return api.post(`/chat/api/c/${encodeURIComponent(id)}/messages`, { text: text.slice(0, 4000), cid, ...m });
        },
        /** Pick a file and send it ({ cancelled } when none was picked) */
        'chat.sendFile': async (id, cid) => {
            need(validId(id) && validId(cid || 'x'));
            const file = await pickFile();
            if (!file) return { cancelled: true };
            const stat = fs.statSync(file);
            if (stat.size > CHAT_FILE_MAX) throw said(413, 'file-too-large', '文件超过 50 MB，不能发送。', 'The file is larger than 50 MB, so it cannot be sent.');
            send('chat-file', { id, cid, name: path.basename(file), size: stat.size });
            const form = await fileForm({ cid }, 'file', file);
            return api.call('POST', `/chat/api/c/${encodeURIComponent(id)}/messages`, form, { timeoutMs: 15 * 60e3 });
        },
        /**
         * A pasted or dropped image or file, sent as chat.sendFile sends a picked one, with the message's text, shots and
         * @mentions: { name, type, bytes (Uint8Array | ArrayBuffer), text?, shots?: [task ids] (≤5), mentions?: [account ids] (≤20) }.
         * Larger than 50 MB: 413 file-too-large
         */
        'chat.sendData': async (id, cid, o) => {
            need(validId(id));
            const { form, name, size } = chatDataForm(cid, o);
            send('chat-file', { id, cid, name, size });
            return api.call('POST', `/chat/api/c/${encodeURIComponent(id)}/messages`, form, { timeoutMs: 15 * 60e3 });
        },
        'chat.read': (id) => { need(validId(id)); return api.post(`/chat/api/c/${encodeURIComponent(id)}/read`).then(() => { checkUnread(); return true; }); },
        'chat.translate': (id, seq, to) => {
            need(validId(id) && Number.isSafeInteger(seq) && seq > 0);
            return api.post(`/chat/api/c/${encodeURIComponent(id)}/messages/${seq}/translate`, to === 'zh' || to === 'en' ? { to } : {});
        },
        'chat.typing': (id, on) => { need(validId(id)); return live.send('chat.typing', { id, on: Boolean(on) }); },
        'chat.download': (id, seq, name) => {
            need(validId(id) && Number.isSafeInteger(seq) && seq > 0);
            return startDownload({ urlPath: `/chat/files/${encodeURIComponent(id)}/${seq}?download=1`, name: safeName(str(name, 200), `file-${seq}`), meta: { conv: id } });
        },
        /** An image in a message, as a data: address for the window (it loads nothing from the network) */
        'chat.image': async (id, seq) => {
            need(validId(id) && Number.isSafeInteger(seq) && seq > 0);
            const r = await api.authed(`/chat/files/${encodeURIComponent(id)}/${seq}`, { headers: { Accept: 'image/*' } });
            const type = (r.headers.get('content-type') || '').split(';')[0].trim();
            if (!r.ok || !/^image\/(png|jpeg|gif|webp|bmp)$/.test(type) || Number(r.headers.get('content-length') || 0) > IMAGE_MAX) {
                try { await r.body?.cancel(); } catch (_) { /* gone */ }
                return '';
            }
            const buf = Buffer.from(await r.arrayBuffer());
            if (buf.length > IMAGE_MAX) return '';
            return `data:${type};base64,${buf.toString('base64')}`;
        },
        'notices.list': (before) => api.get(`/notices/api?limit=50${/^\d{1,20}$/.test(String(before || '')) ? `&before=${before}` : ''}`),
        'notices.read': (ids) => api.post('/notices/api/read', ids === 'all' ? { all: true } : { ids: (Array.isArray(ids) ? ids : []).map(String).filter((x) => /^\d{1,20}$/.test(x)).slice(0, 500) }),
    };
};
