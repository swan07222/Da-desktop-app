// @ts-check
'use strict';

// A local copy of the chats, so the Messages screen opens at once and still shows the last messages when the site cannot be
// reached: the conversation list and the newest messages of each conversation (at most PER_CONV), for the signed-in account
// only, encrypted with Electron's safeStorage (Windows: only this Windows user can read it). Never written when encryption is
// not available (then it lives in memory only). Removed when the person signs out. Kept apart from Electron for tests.

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { canSeal, seal, unseal } = require('../net/sealed');

const PER_CONV = 100;
const MAX_CONVS = 200;
/** One write when the chats settle (a busy conversation changes many times a second) */
const SAVE_MS = 3000;

function createChatCache(dir, safeStorage, { saveMs = SAVE_MS } = {}) {
    const file = path.join(dir, 'chat-cache.bin');
    let account = '';
    let data = null; // { account, conversations, messages: { id: [..] } }
    let timer = null;
    let reading = null;    // the async read of the file for this account
    let generation = 0;    // bumped by clear(): a read or a write from before is dropped
    const seqOf = (m) => Number(m && m.seq) || 0;
    const mergeMessages = (a = [], b = []) => {
        const by = new Map(a.map((m) => [seqOf(m), m]));
        for (const m of b) if (seqOf(m)) by.set(seqOf(m), m);
        return [...by.values()].sort((x, y) => seqOf(x) - seqOf(y)).slice(-PER_CONV);
    };

    /** The copy for this account; its file is read async (decrypting never blocks the app) and merged under what came since */
    function load(accountId) {
        if (data && account === accountId) return data;
        account = accountId;
        data = { account: accountId, conversations: [], messages: {} };
        reading = canSeal(safeStorage) ? read(accountId) : Promise.resolve();
        return data;
    }
    async function read(accountId) {
        const started = generation;
        try {
            const { text, again } = await unseal(safeStorage, await fsp.readFile(file));
            const v = JSON.parse(text);
            if (started !== generation || account !== accountId || !data || !v || v.account !== accountId) return;
            if (!data.conversations.length) data.conversations = Array.isArray(v.conversations) ? v.conversations : [];
            for (const [id, list] of Object.entries(v.messages || {})) data.messages[id] = mergeMessages(list, data.messages[id]);
            if (again) save();
        } catch (_) { /* none yet, or another account's */ }
    }
    function save() {
        clearTimeout(timer);
        const mine = generation;
        timer = setTimeout(async () => {
            if (!data || mine !== generation || !canSeal(safeStorage)) return;
            try {
                const sealed = await seal(safeStorage, JSON.stringify(data));
                if (mine !== generation) return;
                await fsp.mkdir(dir, { recursive: true });
                const tmp = `${file}.part`;
                await fsp.writeFile(tmp, sealed);
                if (mine !== generation) { await fsp.rm(tmp, { force: true }); return; }
                await fsp.rename(tmp, file);
            } catch (_) { /* the copy is a convenience */ }
        }, saveMs);
        if (timer.unref) timer.unref();
    }

    return {
        /** The copy of this account read from disk (the window asks for it when the site cannot be reached) */
        async ready(accountId) { load(accountId); await reading; return data; },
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
            d.messages[id] = mergeMessages(d.messages[id], got);
            const ids = Object.keys(d.messages);
            if (ids.length > MAX_CONVS) for (const k of ids.slice(0, ids.length - MAX_CONVS)) delete d.messages[k];
            save();
            return out;
        },
        messages(accountId, id) { return load(accountId).messages[id] || []; },
        /** Signed out: the copy goes */
        clear() {
            clearTimeout(timer);
            generation += 1;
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
