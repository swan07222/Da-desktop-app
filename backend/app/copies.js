// @ts-check
'use strict';

// The site's last answers for the screens a person may want while there is no connection (tasks, notices, announcements, briefs,
// a project's guide, plan, pay, a client's projects), for the signed-in account only: a table in desktop.sqlite, sealed as the chat copy is (safeStorage;
// without it nothing is kept). Removed at sign-out. Only copies: losing one loses nothing, so no failure here reaches a screen.

const crypto = require('crypto');
const { canSeal, seal, unseal } = require('../net/sealed');
const { withDatabase } = require('./database');

const MAX_COPIES = 60;
const MAX_CHARS = 4_000_000;
const AGAIN_MS = 3000;
const TABLE = 'CREATE TABLE IF NOT EXISTS page_copies (id TEXT PRIMARY KEY, at INTEGER NOT NULL, payload BLOB NOT NULL) STRICT';
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex');

function createCopies(dir, safeStorage, { site = () => '', now = () => Date.now(), onError = (_err) => {} } = {}) {
    /** Goes up at sign-out: work still under way is then nobody's */
    let turn = 0;
    /** @type {Map<string, string>} what was written last, so the same answer (a list asked for every minute) is not written again */
    let written = new Map();
    /** @type {NodeJS.Timeout | null} the delete at sign-out failed: nothing is read or written until it is done */
    let clearing = null;
    const idOf = (accountId, address) => hash(JSON.stringify([site(), accountId, address]));

    function remove() {
        if (clearing) clearTimeout(clearing);
        try {
            withDatabase(dir, (db) => { db.exec(TABLE); db.exec('DELETE FROM page_copies'); });
            clearing = null;
        } catch (err) {
            onError(err);
            clearing = setTimeout(remove, AGAIN_MS);
            clearing.unref();
        }
    }

    return {
        /** Keep an answer under its address, in place of the one before */
        async put(accountId, address, answer) {
            try {
                if (clearing || !accountId || !canSeal(safeStorage)) return;
                const text = JSON.stringify(answer);
                const id = idOf(accountId, address);
                const mark = hash(text);
                if (text.length > MAX_CHARS || written.get(id) === mark) return;
                const mine = turn;
                written.set(id, mark);
                const sealed = await seal(safeStorage, text);
                if (mine !== turn || clearing || written.get(id) !== mark) return;
                withDatabase(dir, (db) => {
                    db.exec(TABLE);
                    db.prepare('INSERT OR REPLACE INTO page_copies (id, at, payload) VALUES (?, ?, ?)').run(id, now(), sealed);
                    db.prepare('DELETE FROM page_copies WHERE id NOT IN (SELECT id FROM page_copies ORDER BY at DESC LIMIT ?)').run(MAX_COPIES);
                });
            } catch (err) { written = new Map(); onError(err); }
        },
        /** The answer kept for this address; null: none */
        async get(accountId, address) {
            try {
                if (clearing || !accountId || !canSeal(safeStorage)) return null;
                const mine = turn;
                const row = withDatabase(dir, (db) => { db.exec(TABLE); return db.prepare('SELECT payload FROM page_copies WHERE id = ?').get(idOf(accountId, address)); });
                if (!row) return null;
                const { text } = await unseal(safeStorage, Buffer.from(/** @type {Uint8Array} */ (row.payload)));
                return mine === turn ? JSON.parse(text) : null;
            } catch (err) { onError(err); return null; }
        },
        /** Signed out: they go */
        clear() {
            turn += 1;
            written = new Map();
            remove();
        }
    };
}

module.exports = { createCopies, MAX_COPIES };
