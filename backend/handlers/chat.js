// @ts-check
'use strict';

// The window asks: chat.*, notices.* and meet.available

const fs = require('fs');
const path = require('path');
const { desktopCapturer } = require('electron');
const { validId } = require('../shared/rules');
const { ApiError, discard, limitedBytes } = require('../net/response');
const { openStream } = require('../net/stream');
const { safeName } = require('../transfers/files');
const { sortConversations } = require('../chat/chatcache');
const { chatDataForm, partsOf, noteFileLimit, fileLimit, timeName, TYPE_RE } = require('../chat/chatform');
const { fileForm } = require('../shared/helpers');
const { studioWindow, windowOf, createPreviews } = require('../chat/studioshot');
const { checkUploadPath, tooLarge, multipart, streamed } = require('../net/upload');

const IMAGE_MAX = 8 * 1024 * 1024;
/** The types of picked files the chat shows itself (the window knows the type of a dropped file; a picked one has its name only) */
const TYPES = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
    mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4',
    pdf: 'application/pdf', txt: 'text/plain', zip: 'application/zip'
};
const typeOfName = (name) => TYPES[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream';

module.exports = (ctx) => {
    const { api, settings, live, chatCache, send, pins, checkUnread, pickFile, startDownload, need, str, said, grants, calls } = ctx;
    /**
     * A chat message's form, sent as a body streamed from disk: its progress is told as it goes ('upload' { id: cid, loaded,
     * total }) and the window may stop it by its cid (site.cancel)
     */
    async function postForm(id, cid, form) {
        const session = api.sessionSignal();
        const voice = form.has('voice');
        const body = multipart(partsOf(form));
        const run = calls.start(cid);
        const out = streamed(body, (loaded, total) => send('upload', { id: cid, loaded, total }));
        const post = () => api.call('POST', `/chat/api/c/${encodeURIComponent(id)}/messages`, out.body, {
            headers: out.headers, timeoutMs: voice ? 60_000 : 15 * 60e3, signal: run.signal
        });
        try {
            return await post();
        } catch (err) {
            // A lost acknowledgement is safe to retry once only with a cid the server deduplicates.
            if (!voice || !/^[A-Za-z0-9_-]{8,64}$/.test(cid || '') || err?.code !== 'network'
                || err.status !== 0 || session.aborted || run.signal?.aborted) throw err;
            return await post();
        } finally { run.end(); }
    }
    const previews = createPreviews();
    async function captureStudio() {
        // Studio's own window: by Blender's process id, else its exact title (backend/chat/studioshot.js)
        const hwnd = ctx.studio && ctx.studio.pid ? await windowOf(ctx.studio.pid()) : '';
        const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1920, height: 1200 }, fetchWindowIcons: false });
        const src = studioWindow(sources, hwnd);
        if (!src) throw said(404, 'no-studio-window', '找不到 Studio 的窗口：请先打开 Studio（不要最小化）。', 'Studio\'s window is not there: open Studio first (not minimised).');
        const name = `studio-${timeName()}.png`;
        return { image: src.thumbnail, png: src.thumbnail.toPNG(), name };
    }
    return {
        /**
         * The conversations, pinned first (in pin order, each { pinned }), then the newest message first. When the site cannot
         * be reached: the copy kept here, with { cached: true }
         */
        'chat.list': async () => {
            const a = api.account();
            const session = api.sessionSignal();
            try {
                const out = await api.get('/chat/api/conversations');
                noteFileLimit(session, out);
                if (a && !session.aborted) {
                    ctx.observeChats(a.id, out);
                    chatCache.putList(a.id, out);
                }
                return { ...out, conversations: sortConversations(out.conversations || [], pins()) };
            } catch (e) {
                if (!(a && !session.aborted && e instanceof ApiError && e.status === 0 && e.code === 'network')) throw e;
                await chatCache.ready(a.id);
                if (session.aborted) throw e;
                return { ok: true, cached: true, conversations: sortConversations(chatCache.list(a.id), pins()) };
            }
        },
        'chat.messages': async (id, q) => {
            need(validId(id));
            const query = q && typeof q === 'object' ? (Number(q.after) > 0 ? `?after=${Math.floor(q.after)}` : Number(q.before) > 0 ? `?before=${Math.floor(q.before)}` : '') : '';
            const a = api.account();
            const session = api.sessionSignal();
            try {
                const out = await api.get(`/chat/api/c/${encodeURIComponent(id)}/messages${query}`);
                noteFileLimit(session, out);
                if (a && !session.aborted) chatCache.putMessages(a.id, id, out);
                return out;
            } catch (e) {
                if (!(a && !session.aborted && !query && e instanceof ApiError && e.status === 0 && e.code === 'network')) throw e;
                await chatCache.ready(a.id);
                if (session.aborted) throw e;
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
         * "Send Studio screenshot": a picture of Blender's window (Ybtianke Studio), sent as an image into the conversation.
         * 404 'no-studio-window' when Blender's window is not there (or minimised). o.preview: only taken and shown first →
         * { token, preview (a smaller data: picture), name, size }; o.token: send the one shown (410 'shot-gone' when it is
         * too old). No o: taken and sent at once
         */
        'chat.studioShot': async (id, cid, o) => {
            need(validId(id) && validId(cid || 'x'));
            const session = api.sessionSignal();
            if (o && o.preview) {
                const shot = await captureStudio();
                session.throwIfAborted();
                const token = previews.keep(session, id, shot);
                const small = shot.image.getSize().width > 960 ? shot.image.resize({ width: 960 }) : shot.image;
                return { token, preview: `data:image/jpeg;base64,${small.toJPEG(80).toString('base64')}`, name: shot.name, size: shot.png.length };
            }
            let png;
            let name;
            if (o && o.token !== undefined) {
                const kept = previews.take(session, id, o.token);
                if (!kept) {
                    throw said(410, 'shot-gone', '这张截图已过期，请重新截图。', 'This screenshot is too old; take it again.');
                }
                ({ png, name } = kept);
            } else {
                ({ png, name } = await captureStudio());
                session.throwIfAborted();
            }
            const max = fileLimit(session);
            if (png.length > max) throw tooLarge(max);
            send('chat-file', { id, cid, name, size: png.length });
            const form = new FormData();
            if (cid) form.append('cid', cid);
            form.append('file', new Blob([png], { type: 'image/png' }), name);
            return postForm(id, cid, form);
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
            const session = api.sessionSignal();
            const file = await pickFile();
            if (!file || session.aborted) return { cancelled: true };
            const stat = fs.statSync(file);
            const max = fileLimit(session);
            if (stat.size > max) throw tooLarge(max);
            const form = await fileForm({ cid }, 'file', file);
            if (session.aborted) return { cancelled: true };
            send('chat-file', { id, cid, name: path.basename(file), size: stat.size });
            return postForm(id, cid, form);
        },
        /**
         * Pick a file without sending it: { path, name, size, type } ({ cancelled: true } when none was picked). The path is
         * granted like a dropped file's: chat.sendData(id, cid, { path, type, text … }) sends it, read from disk then
         */
        'chat.pickFile': async () => {
            const session = api.sessionSignal();
            const file = await pickFile();
            if (!file || session.aborted) return { cancelled: true };
            grants.grant(file);
            if (!grants.has(file)) throw said(400, 'not-local', '不能直接发送网络位置上的文件，请先复制到这台电脑。', 'A file on a network location cannot be sent from there: copy it to this PC first.');
            const f = checkUploadPath(file, grants, fileLimit(session));
            if (!f.size) throw said(400, 'empty-file', '这个文件是空的。', 'This file is empty.');
            return { path: f.path, name: f.name, size: f.size, type: typeOfName(f.name) };
        },
        /** The messages being written and not sent, by conversation: { [id]: text } (kept encrypted on this PC until sign-out) */
        'chat.drafts': async () => {
            const a = api.account();
            const session = api.sessionSignal();
            if (!a) return {};
            const all = await ctx.drafts.list(a.id);
            return session.aborted ? {} : all;
        },
        /** Keep a conversation's draft ('' forgets it): false when nobody is signed in */
        'chat.saveDraft': (id, text) => {
            need(validId(id) && typeof text === 'string');
            const a = api.account();
            if (!a) return false;
            ctx.drafts.set(a.id, id, text);
            return true;
        },
        /**
         * A recording or pasted/dropped file, with optional replyTo (sequence) and voice (milliseconds):
         * { name, type, bytes (Uint8Array | ArrayBuffer), text?, shots?: [task ids] (≤5), mentions?: [account ids] (≤20) }.
         * A dropped or pasted file that is on disk comes as { path } instead of bytes: only a path the person gave the app
         * (net/upload.js grants), read from disk as it is sent. Larger than the account's limit: 413 file-too-large
         */
        'chat.sendData': async (id, cid, o) => {
            need(validId(id));
            const session = api.sessionSignal();
            const max = fileLimit(session);
            let file = null;
            if (o && typeof o === 'object' && o.path !== undefined) {
                const f = checkUploadPath(o.path, grants, max);
                const type = typeof o.type === 'string' && TYPE_RE.test(o.type) ? o.type : '';
                file = { blob: await fs.openAsBlob(f.path, type ? { type } : {}), size: f.size, name: f.name };
            }
            if (session.aborted) return { cancelled: true };
            const { form, name, size } = chatDataForm(cid, o, file, max);
            send('chat-file', { id, cid, name, size });
            return postForm(id, cid, form);
        },
        'chat.read': (id) => { need(validId(id)); return api.post(`/chat/api/c/${encodeURIComponent(id)}/read`).then(() => { checkUnread(); return true; }); },
        'chat.translate': (id, seq, to) => {
            need(validId(id) && Number.isSafeInteger(seq) && seq > 0);
            return api.post(`/chat/api/c/${encodeURIComponent(id)}/messages/${seq}/translate`, to === 'zh' || to === 'en' ? { to } : {});
        },
        // up the live connection; it just closed (the window does not know yet): the same signal as a request
        'chat.typing': (id, on) => {
            need(validId(id));
            if (live.send('chat.typing', { id, on: Boolean(on) })) return true;
            return api.post(`/chat/api/c/${encodeURIComponent(id)}/typing`, { on: on ? '1' : '0' }).then(() => true, () => false);
        },
        'chat.download': (id, seq, name) => {
            need(validId(id) && Number.isSafeInteger(seq) && seq > 0);
            return startDownload({ urlPath: `/chat/files/${encodeURIComponent(id)}/${seq}?download=1`, name: safeName(str(name, 200), `file-${seq}`), meta: { conv: id } });
        },
        /** An image in a message, as a data: address for the window (it loads nothing from the network) */
        'chat.image': async (id, seq) => {
            need(validId(id) && Number.isSafeInteger(seq) && seq > 0);
            const r = await openStream(api, `/chat/files/${encodeURIComponent(id)}/${seq}`, { headers: { Accept: 'image/*' } });
            const type = (r.headers.get('content-type') || '').split(';')[0].trim();
            if (!r.ok || !/^image\/(png|jpeg|gif|webp|bmp)$/.test(type)) {
                await discard(r);
                return '';
            }
            const buf = await limitedBytes(r, IMAGE_MAX);
            if (!buf) return '';
            return `data:${type};base64,${buf.toString('base64')}`;
        },
        'notices.list': (before) => api.get(`/notices/api?limit=50${/^\d{1,20}$/.test(String(before || '')) ? `&before=${before}` : ''}`),
        'notices.read': (ids) => api.post('/notices/api/read', ids === 'all' ? { all: true } : { ids: (Array.isArray(ids) ? ids : []).map(String).filter((x) => /^\d{1,20}$/.test(x)).slice(0, 500) }),
    };
};
