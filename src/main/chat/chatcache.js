'use strict';

// A local copy of the chats, so the Messages screen opens at once and still shows the last messages when the site cannot be
// reached: the conversation list and the newest messages of each conversation (at most PER_CONV), for the signed-in account
// only, encrypted with Electron's safeStorage (Windows: only this Windows user can read it). Never written when encryption is
// not available (then it lives in memory only). Removed when the person signs out. Kept apart from Electron for tests.

const fs = require('fs');
const path = require('path');

const PER_CONV = 100;
const MAX_CONVS = 200;

function createChatCache(dir, safeStorage) {
    const file = path.join(dir, 'chat-cache.bin');
    let account = '';
    let data = null; // { account, conversations, messages: { id: [..] } }
    let timer = null;
    const canEncrypt = () => { try { return safeStorage.isEncryptionAvailable(); } catch (_) { return false; } };

    function load(accountId) {
        if (data && account === accountId) return data;
        account = accountId;
        data = { account: accountId, conversations: [], messages: {} };
        if (!canEncrypt()) return data;
        try {
            const v = JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
            if (v && v.account === accountId) data = { account: accountId, conversations: v.conversations || [], messages: v.messages || {} };
        } catch (_) { /* none yet, or another account's */ }
        return data;
    }
    function save() {
        clearTimeout(timer);
        timer = setTimeout(() => {
            if (!data || !canEncrypt()) return;
            try {
                fs.mkdirSync(dir, { recursive: true });
                const tmp = `${file}.part`;
                fs.writeFileSync(tmp, safeStorage.encryptString(JSON.stringify(data)));
                fs.renameSync(tmp, file);
            } catch (_) { /* the copy is a convenience */ }
        }, 300);
        if (timer.unref) timer.unref();
    }
    const seqOf = (m) => Number(m && m.seq) || 0;

    return {
        /** The site's conversation list: keep it (the newest first), answer it */
        putList(accountId, out) {
            const d = load(accountId);
            const list = Array.isArray(out && out.conversations) ? out.conversations : [];
            d.conversations = list.slice(0, MAX_CONVS);
            save();
            return out;
        },
        list(accountId) { return load(accountId).conversations; },
        /** Messages from the site (a page of them): merged into the copy by their number */
        putMessages(accountId, id, out) {
            const d = load(accountId);
            const got = Array.isArray(out && out.messages) ? out.messages : [];
            if (!got.length) return out;
            const by = new Map((d.messages[id] || []).map((m) => [seqOf(m), m]));
            for (const m of got) if (seqOf(m)) by.set(seqOf(m), m);
            d.messages[id] = [...by.values()].sort((a, b) => seqOf(a) - seqOf(b)).slice(-PER_CONV);
            const ids = Object.keys(d.messages);
            if (ids.length > MAX_CONVS) for (const k of ids.slice(0, ids.length - MAX_CONVS)) delete d.messages[k];
            save();
            return out;
        },
        messages(accountId, id) { return load(accountId).messages[id] || []; },
        /** Signed out: the copy goes */
        clear() {
            clearTimeout(timer);
            data = null;
            account = '';
            try { fs.rmSync(file, { force: true }); } catch (_) { /* gone */ }
        }
    };
}

/** Conversations in the order the window shows them: pinned first (in pin order), then the newest message first */
function sortConversations(list, pins = []) {
    const at = (c) => {
        const v = (c && c.last && (c.last.at || c.last.createdAt)) || (c && (c.updatedAt || c.at)) || 0;
        return typeof v === 'number' ? v : Date.parse(v) || 0;
    };
    const pinned = new Map(pins.map((id, i) => [id, i]));
    return [...list].sort((a, b) => {
        const pa = pinned.has(a.id) ? pinned.get(a.id) : Infinity;
        const pb = pinned.has(b.id) ? pinned.get(b.id) : Infinity;
        if (pa !== pb) return pa - pb;
        return at(b) - at(a);
    }).map((c) => ({ ...c, pinned: pinned.has(c.id) }));
}

module.exports = { createChatCache, sortConversations, PER_CONV };
