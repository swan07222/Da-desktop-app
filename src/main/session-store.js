'use strict';

// The sign-in kept between starts: the refresh token (and who signed in, for opening without network), encrypted with
// Electron's safeStorage (Windows DPAPI: only this Windows user can read it) in the app's data folder (session.bin).
// When encryption is not available, nothing is written: the sign-in lasts until the app quits.

const fs = require('fs');
const path = require('path');

function createSessionStore(dir, safeStorage) {
    const file = path.join(dir, 'session.bin');
    let memory = null;
    const canEncrypt = () => {
        try { return safeStorage.isEncryptionAvailable(); } catch (_) { return false; }
    };
    return {
        load() {
            if (memory) return memory;
            if (!canEncrypt()) return null;
            try {
                memory = JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
                return memory;
            } catch (_) {
                return null;
            }
        },
        save(value) {
            memory = value;
            if (!canEncrypt()) return;
            try {
                fs.mkdirSync(dir, { recursive: true });
                const tmp = `${file}.part`;
                fs.writeFileSync(tmp, safeStorage.encryptString(JSON.stringify(value)));
                fs.renameSync(tmp, file);
            } catch (_) { /* kept in memory for this run */ }
        },
        clear() {
            memory = null;
            try { fs.rmSync(file, { force: true }); } catch (_) { /* gone */ }
        }
    };
}

module.exports = { createSessionStore };
