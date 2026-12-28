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
const { withDatabase, transaction } = require('../app/database');

const PER_CONV = 100;
const MAX_CONVS = 200;
/** One write when the chats settle (a busy conversation changes many times a second) */
const SAVE_MS = 3000;

/** A quote of a message that is gone: who wrote it stays, the window says what became of it */
const quoteGone = ({ seq, from, fromName }) => ({ seq, from, fromName, text: '', file: '', gone: true });

/** The messages without what was deleted for everyone (gone: their numbers). Of such a message its number stays, so the copy has no hole */
function withoutGone(list, gone) {
    if (!gone?.size) return list;
    const next = list.map((m) => {
        if (gone.has(m.seq)) return m.deleted ? m : { seq: m.seq, from: m.from, at: m.at, text: '', file: null, recalled: true, deleted: true };
        return m.reply && !m.reply.gone && gone.has(m.reply.seq) ? { ...m, reply: quoteGone(m.reply) } : m;
    });
    return next.some((m, i) => m !== list[i]) ? next : list;
}

function createChatCache(dir, safeStorage, { saveMs = SAVE_MS, site = () => '', onError = (_err) => {} } = {}) {
    const file = path.join(dir, 'chat-cache.bin');
    let data = null;
    let timer = null;
    let clearRetry = null;
    let reading = Promise.resolve();
    let writing = Promise.resolve();
    const seqOf = (m) => Number(m && m.seq) || 0;
    const mergeMessages = (a = [], b = []) => {
        const by = new Map(a.map((m) => [seqOf(m), m]));
        for (const m of b) if (seqOf(m)) by.set(seqOf(m), m);
        return [...by.values()].sort((x, y) => seqOf(x) - seqOf(y)).slice(-PER_CONV);
    };

    // A new object invalidates all pending work, even when the same person signs in again.
    function load(accountId) {
        if (data && data.account === accountId && data.site === site()) return data;
        clearTimeout(timer);
        timer = null;
        data = { account: accountId, site: site(), conversations: null, messages: Object.create(null), gone: new Map(), saved: [] };
        reading = !clearRetry && canSeal(safeStorage) ? read(data).catch(onError) : Promise.resolve();
        return data;
    }
    /** Every message kept passes here: an answer that was on its way when a message was deleted still brings its words */
    const keep = (d, id, list) => { d.messages[id] = withoutGone(list, d.gone.get(id)); };
    /** Deleted for everyone: known from now on, and out of what is kept. True when any was news (the list names them each time) */
    function forget(d, id, seqs) {
        const known = d.gone.get(id) || new Set();
        const news = (Array.isArray(seqs) ? seqs : []).filter((x) => Number.isSafeInteger(x) && !known.has(x));
        if (!news.length) return false;
        for (const x of news) known.add(x);
        d.gone.set(id, known);
        if (d.messages[id]) keep(d, id, d.messages[id]);
        if (d.conversations?.some((c) => c.id === id && c.last && known.has(c.last.seq) && !c.last.deleted)) {
            d.conversations = d.conversations.map((c) => (c.id === id && c.last ? { ...c, last: { seq: c.last.seq, from: c.last.from, at: c.last.at, text: '', file: '', deleted: true } } : c));
        }
        return true;
    }
    function trim(d) {
        const ids = Object.keys(d.messages);
        for (const id of ids.slice(0, Math.max(0, ids.length - MAX_CONVS))) delete d.messages[id];
    }
    async function read(d) {
        const rows = withDatabase(dir, db => db.prepare('SELECT slot, payload FROM chat_cache ORDER BY slot').all());
        const messages = Object.create(null);
        let rewrite = false;
        if (!rows.length) {
            let bytes;
            try { bytes = await fsp.readFile(file); } catch (e) {
                if (e.code === 'ENOENT') return;
                throw e;
            }
            const { text } = await unseal(safeStorage, bytes);
            const v = JSON.parse(text);
            if (d !== data || v.account !== d.account) return;
            if (!d.conversations && Array.isArray(v.conversations)) d.conversations = v.conversations.slice(0, MAX_CONVS);
            for (const [id, list] of Object.entries(v.messages || {})) {
                if (Array.isArray(list)) messages[id] = mergeMessages([], list);
            }
            rewrite = true;
        }
        for (const { slot, payload } of rows) {
            if (d !== data) return;
            const { text, again } = await unseal(safeStorage, Buffer.from(payload));
            const v = JSON.parse(text);
            if (d !== data || v.account !== d.account || v.site !== d.site) return;
            if (slot === 0) d.conversations ??= v.items;
            else messages[v.id] = v.items;
            if (again) rewrite = true;
            else d.saved[slot] = v.items;
        }
        // A network response can arrive while decrypting. Keep those messages and any explicit empty list.
        for (const [id, list] of Object.entries(d.messages)) messages[id] = mergeMessages(messages[id], list);
        d.messages = messages;
        for (const id of d.gone.keys()) if (messages[id]) keep(d, id, messages[id]);
        trim(d);
        if (rewrite) save();
    }

    // Slot zero is the conversation list. Each other slot is one encrypted thread, including its ID.
    // Lists are replaced on update, so unchanged slots can be skipped without decrypting them again.
    async function write(d, ready) {
        await ready;
        if (d !== data || clearRetry || !canSeal(safeStorage)) return;
        d.conversations ??= [];
        const entries = [['', d.conversations], ...Object.entries(d.messages)];
        const changes = new Map();
        for (const [slot, [id, items]] of entries.entries()) {
            if (d !== data) return;
            if (d.saved[slot] === items) continue;
            changes.set(slot, await seal(safeStorage, JSON.stringify({ site: d.site, account: d.account, id, items })));
        }
        if (d !== data) return;
        withDatabase(dir, db => transaction(db, () => {
            db.prepare('DELETE FROM chat_cache WHERE slot >= ?').run(entries.length);
            const put = db.prepare('INSERT OR REPLACE INTO chat_cache (slot, payload) VALUES (?, ?)');
            for (const [slot, bytes] of changes) put.run(slot, bytes);
        }));
        d.saved = entries.map(([, items]) => items);
        fs.rmSync(file, { force: true }); // retire the legacy copy only after commit
    }
    function flush() {
        if (timer) {
            clearTimeout(timer);
            timer = null;
            const d = data;
            const ready = reading;
            writing = writing.then(() => write(d, ready)).catch(onError);
        }
        return writing;
    }
    function save() {
        clearTimeout(timer);
        timer = setTimeout(flush, saveMs);
        if (timer.unref) timer.unref();
    }

    // If another process holds a lock during sign-out, keep the next session in memory
    // until deletion succeeds. A delayed delete must never erase a new session's writes.
    function removeCopy() {
        clearTimeout(clearRetry);
        try {
            fs.rmSync(file, { force: true });
            withDatabase(dir, db => db.exec('DELETE FROM chat_cache'));
            clearRetry = null;
            if (data) save();
        } catch (err) {
            onError(err);
            clearRetry = setTimeout(removeCopy, 3000);
            clearRetry.unref();
        }
    }

    return {
        flush,
        /** The copy of this account read from disk (the window asks for it when the site cannot be reached) */
        async ready(accountId) { const d = load(accountId); await reading; return d === data ? d : null; },
        /** The site's conversation list: keep it (the newest first), answer it */
        putList(accountId, out) {
            const d = load(accountId);
            const list = Array.isArray(out && out.conversations) ? out.conversations : [];
            d.conversations = list.slice(0, MAX_CONVS);
            for (const c of list) forget(d, c.id, c.deleted);
            save();
            return out;
        },
        list(accountId) { return load(accountId).conversations || []; },
        /** Messages from the site (a page of them): merged into the copy by their number */
        putMessages(accountId, id, out) {
            const d = load(accountId);
            const got = Array.isArray(out && out.messages) ? out.messages : [];
            if (!got.length) return out;
            keep(d, id, mergeMessages(d.messages[id], got));
            trim(d);
            save();
            return out;
        },
        /**
         * Messages that changed (edited, recalled, reacted to): renewed where the copy has them, else nothing (one it does
         * not have would stand apart from the rest). True when the copy had one of them.
         */
        renewMessages(accountId, id, list) {
            const d = load(accountId);
            const have = d.messages[id];
            const by = new Map((Array.isArray(list) ? list : []).map((m) => [seqOf(m), m]));
            if (!have || !have.some((m) => by.has(seqOf(m)))) return false;
            keep(d, id, have.map((m) => by.get(seqOf(m)) || m));
            save();
            return true;
        },
        /** Messages deleted for everyone: what the copy holds of them goes, also what is still being read from disk */
        dropMessages(accountId, id, seqs) { if (forget(load(accountId), id, seqs)) save(); },
        /** The conversations with messages in the copy, the newest first: [{ id, seq, at }] of each one's newest message */
        newest(accountId) {
            const at = (m) => Date.parse(m.at) || 0;
            return Object.entries(load(accountId).messages).filter(([, list]) => list.length)
                .map(([id, list]) => { const m = list[list.length - 1]; return { id, seq: seqOf(m), at: at(m) }; })
                .sort((a, b) => b.at - a.at);
        },
        /** No longer in this conversation: its copy goes, also what is still being read from disk */
        async remove(accountId, id) {
            const d = load(accountId);
            await reading;
            if (d !== data) return;
            delete d.messages[id];
            if (d.conversations) d.conversations = d.conversations.filter((c) => c.id !== id);
            save();
        },
        messages(accountId, id) { return load(accountId).messages[id] || []; },
        /** Signed out: the copy goes */
        clear() {
            clearTimeout(timer);
            timer = null;
            data = null;
            removeCopy();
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
    // Parse each ISO timestamp once. Stable sorting preserves the server order for equal dates.
    return list.map(c => ({ conversation: c, rank: pinned.get(c.id) ?? Infinity, time: at(c) }))
        .sort((a, b) => a.rank === b.rank ? b.time - a.time : a.rank - b.rank)
        .map(({ conversation, rank }) => ({ ...conversation, pinned: rank !== Infinity }));
}

module.exports = { createChatCache, sortConversations, PER_CONV };
