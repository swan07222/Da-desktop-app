// @ts-check
'use strict';

// Only the main process opens the profile database. Keep transactions synchronous and short.
// In particular, never hold a lock while waiting for safeStorage or the network.
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

const DATABASE = 'desktop.sqlite';

function transaction(db, write) {
    db.exec('BEGIN IMMEDIATE');
    try {
        write();
        db.exec('COMMIT');
    } catch (err) {
        db.exec('ROLLBACK');
        throw err;
    }
}

function legacySettings(dir, onError) {
    // a broken database was put aside here (setAside): settings.json is then the copy left from long ago, with the site's address
    // of that time. It stays as the backup it is, and the settings start new
    if (fs.existsSync(path.join(dir, `${DATABASE}.bad`))) return {};
    const file = path.join(dir, 'settings.json');
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (err) {
        if (err.code === 'ENOENT') return {};
        throw err;
    }
    try {
        const data = JSON.parse(text);
        if (data && typeof data === 'object' && !Array.isArray(data)) return data;
    } catch (_) { /* keep the damaged file for recovery */ }
    fs.renameSync(file, file + '.bad');
    onError(new Error('settings.json was not readable: kept as settings.json.bad'));
    return {};
}

function withDatabase(dir, use, onError = (_err) => {}) {
    fs.mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(path.join(dir, DATABASE));
    try {
        db.exec('PRAGMA secure_delete = ON');
        const version = /** @type {{ user_version: number }} */ (db.prepare('PRAGMA user_version').get()).user_version;
        if (version === 0) {
            const settings = legacySettings(dir, onError);
            // The schema and the entire import commit together. Leave the original as a backup.
            transaction(db, () => {
                db.exec(`
                    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
                    CREATE TABLE chat_cache (slot INTEGER PRIMARY KEY, payload BLOB NOT NULL) STRICT;
                    PRAGMA user_version = 1;
                `);
                const insert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
                for (const [key, value] of Object.entries(settings)) insert.run(key, JSON.stringify(value));
            });
        } else if (version !== 1) {
            throw new Error('Unsupported desktop database version: ' + version);
        }
        return use(db);
    } finally {
        db.close();
    }
}

/** The file itself is broken (SQLITE_CORRUPT, SQLITE_NOTADB): opening it again will never work. Not a lock or a full disk */
const damaged = (err) => err?.code === 'ERR_SQLITE_ERROR' && [11, 26].includes(err.errcode & 0xff);

/**
 * Put a broken profile aside (.bad, one kept) so the app can start with a new one. The kept sign-in goes aside too: without the
 * settings the app no longer knows which site its token belongs to, and must not send it to another
 */
function setAside(dir) {
    for (const name of [DATABASE, `${DATABASE}-journal`, `${DATABASE}-wal`, `${DATABASE}-shm`, 'session.bin']) {
        const file = path.join(dir, name);
        if (fs.existsSync(file)) fs.renameSync(file, `${file}.bad`);
    }
}

module.exports = { DATABASE, withDatabase, transaction, damaged, setAside };
