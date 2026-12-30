// @ts-check
'use strict';

// Chat messages being written, and those that did not reach the site yet, for the signed-in account only: one row in
// desktop.sqlite, beside the chat copy (backend/chat/chatcache.js) and sealed the same way (safeStorage; without it they live
// in memory only). Removed at sign-out, not when the site ends the sign-in (leave). The table is made when first needed, so the database stays one an older version of the
// app opens (going back a version).

const fs = require('fs');
const path = require('path');
const { canSeal, seal, unseal } = require('../net/sealed');
const { withDatabase } = require('./database');

const MAX_DRAFTS = 100;
/** As much as a message may hold (chat.send) */
const MAX_TEXT = 4000;
/** Unsent messages kept, and how long one may be (as JSON: its words, who it mentions, what it answers) */
const MAX_UNSENT = 50;
const MAX_UNSENT_CHARS = 20_000;
const SAVE_MS = 500;
const AGAIN_MS = 3000;
const TABLE = 'CREATE TABLE IF NOT EXISTS chat_drafts (slot INTEGER PRIMARY KEY, payload BLOB NOT NULL) STRICT';

function createDrafts(dir, safeStorage, { site = () => '', saveMs = SAVE_MS, onError = (_err) => {} } = {}) {
    // Up to 1.1.11 the window kept its drafts in its session storage too: on disk in plain words, also after signing out. The
    // app starts here before any page does, and nothing in that folder outlives the window it was for
    try { fs.rmSync(path.join(dir, 'Session Storage'), { recursive: true, force: true }); } catch (err) { onError(err); }

    /**
     * A new object invalidates work still under way. unsent: null until the window says (what was kept stays until then)
     * @type {{ account: string, site: string, items: Map<string, string>, unsent: any[] | null, before: any[] } | null}
     */
    let data = null;
    let reading = Promise.resolve();
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    let unsaved = false;
    /** @type {NodeJS.Timeout | null} the delete at sign-out failed: nothing is read or written until it is done */
    let clearing = null;

    function load(accountId) {
        if (data && data.account === accountId && data.site === site()) return data;
        clearTimeout(timer);
        unsaved = false;
        const d = { account: accountId, site: site(), items: new Map(), unsent: null, before: [] };
        data = d;
        reading = !clearing && canSeal(safeStorage) ? read(d).catch(onError) : Promise.resolve();
        return d;
    }
    async function read(d) {
        const row = withDatabase(dir, db => { db.exec(TABLE); return db.prepare('SELECT payload FROM chat_drafts WHERE slot = 0').get(); });
        if (!row) return;
        const v = JSON.parse((await unseal(safeStorage, Buffer.from(/** @type {Uint8Array} */ (row.payload)))).text);
        if (d !== data || v.account !== d.account || v.site !== d.site || !Array.isArray(v.items)) return;
        // written while it was read: the newer text stays, and a draft emptied meanwhile stays empty
        d.items = new Map([...v.items.filter(([id]) => !d.items.has(id)), ...d.items]);
        d.before = Array.isArray(v.unsent) ? v.unsent : [];
    }
    const kept = (d) => [...d.items].filter(([, text]) => text).slice(-MAX_DRAFTS);
    const unsentOf = (d) => d.unsent || d.before;
    const textOf = (d) => JSON.stringify({ site: d.site, account: d.account, items: kept(d), unsent: unsentOf(d) });
    function write(sealed) {
        withDatabase(dir, db => { db.exec(TABLE); db.prepare('INSERT OR REPLACE INTO chat_drafts (slot, payload) VALUES (0, ?)').run(sealed); });
        unsaved = false;
    }
    async function save(d) {
        await reading;
        if (d !== data || clearing || !canSeal(safeStorage)) return;
        const text = textOf(d);
        const sealed = await seal(safeStorage, text);
        // cleared, or changed again meanwhile (that change has its own save): this one is old
        if (d !== data || clearing || text !== textOf(d)) return;
        write(sealed);
    }
    function remove() {
        if (clearing) clearTimeout(clearing);
        try {
            withDatabase(dir, db => { db.exec(TABLE); db.exec('DELETE FROM chat_drafts'); });
            clearing = null;
            if (data && (data.items.size || unsentOf(data).length)) soon(data);
        } catch (err) {
            onError(err);
            clearing = setTimeout(remove, AGAIN_MS);
            clearing.unref();
        }
    }
    function soon(d) {
        unsaved = true;
        clearTimeout(timer);
        timer = setTimeout(() => { save(d).catch(onError); }, saveMs);
        if (timer.unref) timer.unref();
    }

    return {
        /** { [conversation]: text } of this account */
        async list(accountId) {
            const d = load(accountId);
            await reading;
            return d === data ? Object.fromEntries(kept(d)) : {};
        },
        /** Keep one conversation's text ('' forgets it); the MAX_DRAFTS written last stay */
        set(accountId, id, text) {
            const d = load(accountId);
            const t = String(text).slice(0, MAX_TEXT);
            d.items.delete(id);
            d.items.set(id, t.trim() ? t : '');
            while (d.items.size > MAX_DRAFTS * 2) d.items.delete(d.items.keys().next().value);
            soon(d);
        },
        /** The messages that did not reach the site yet, as the window gave them (setUnsent) */
        async unsent(accountId) {
            const d = load(accountId);
            await reading;
            return d === data ? unsentOf(d) : [];
        },
        /** Keep these instead (the newest MAX_UNSENT of them; one that is too long is left out) */
        setUnsent(accountId, list) {
            const d = load(accountId);
            d.unsent = list.filter((m) => m && typeof m === 'object' && JSON.stringify(m).length <= MAX_UNSENT_CHARS).slice(-MAX_UNSENT);
            soon(d);
        },
        /** The app quits: what was typed last is written now (nothing can be waited for) */
        flush() {
            clearTimeout(timer);
            if (!data || !unsaved || clearing || !canSeal(safeStorage)) return;
            try { write(safeStorage.encryptString(textOf(data))); } catch (err) { onError(err); }
        },
        /**
         * The site ended the sign-in (it ran out, or was ended elsewhere): nobody chose to leave, so what was written stays,
         * sealed, for the same account when it signs in again. Another account never gets it, and its first save replaces it
         */
        leave() {
            this.flush();
            unsaved = false;
            data = null;
        },
        /** Signed out: the drafts go */
        clear() {
            clearTimeout(timer);
            unsaved = false;
            data = null;
            remove();
        }
    };
}

module.exports = { createDrafts, MAX_DRAFTS, MAX_TEXT, MAX_UNSENT };
