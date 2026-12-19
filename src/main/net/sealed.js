// @ts-check
'use strict';

// Electron's safeStorage, the async way where it has one (Electron 45: encryptStringAsync / decryptStringAsync, which never
// block the main process and say when a value should be sealed again with a newer key), else the old sync calls. No Electron
// here: the stores pass it in, tests pass a stub.

const canSeal = (safe) => { try { return Boolean(safe && safe.isEncryptionAvailable()); } catch (_) { return false; } };

/** text → Buffer */
async function seal(safe, text) {
    if (typeof safe.encryptStringAsync === 'function') {
        try { return await safe.encryptStringAsync(text); } catch (_) { /* the sync call below */ }
    }
    return safe.encryptString(text);
}

/** Buffer → { text, again }: again: sealed with an old key, to be sealed again */
async function unseal(safe, buf) {
    if (typeof safe.decryptStringAsync === 'function') {
        try {
            const r = await safe.decryptStringAsync(buf);
            if (r && typeof r === 'object') return { text: String(r.result), again: r.shouldReEncrypt === true };
            return { text: String(r), again: false };
        } catch (_) { /* the sync call below */ }
    }
    return { text: safe.decryptString(buf), again: false };
}

module.exports = { canSeal, seal, unseal };
