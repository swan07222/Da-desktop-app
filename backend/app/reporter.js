// @ts-check
'use strict';

// Error reports to the site, only when the person turned them on in Settings (off by default) and only while signed in:
// POST /api/v1/app/errors { version, os, kind, where, message, stack } (the site's small endpoint for them). What is sent is scrubbed
// first (scrub): no web addresses (the site's included), no tokens or long keys, no e-mail addresses, and the Windows user
// folder written as ~, and never a file's contents. At most 10 a hour, each different error once. The same scrub keeps the
// app's own log lines clean. Kept apart from Electron so it can be tested.

const LIMIT = 10;
const HOUR = 3600e3;

/** A text with nothing in it that says where the site is, who the person is, or what a token is */
function scrub(text, { home = '' } = {}) {
    let s = String(text == null ? '' : text);
    if (home) {
        const esc = home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        s = s.replace(new RegExp(esc.replace(/\\\\/g, '[\\\\/]'), 'gi'), '~');
    }
    return s
        .replace(/\b(?:password|passphrase|(?:api|private)[_-]?key|secret|(?:access|refresh|pending|verify|id)?[_-]?token)["']?\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;&}]+)/gi, '<token>')
        .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"<>)]+/gi, '<address>')
        .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '<token>')
        .replace(/\b(?:access|refresh|id)?_?token["'=:\s]+[A-Za-z0-9._~+/=-]{8,}/gi, '<token>')
        .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>')
        .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '<address>')
        .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '<key>')
        .slice(0, 4000);
}

/** on(): the person turned reports on; signedIn(); post(body): the API call; version, os; clock for tests */
function createReporter({ on, signedIn, post, version, os, home = '', clock = Date.now }) {
    const sent = [];
    const seen = new Set();
    return {
        /** Report an error (where: 'main' | 'window' | 'studio' …); quietly nothing when off, signed out or over the limit */
        async report(where, err) {
            if (!on() || !signedIn()) return false;
            const message = scrub(err && (err.message || err), { home }).slice(0, 500);
            const stack = scrub(err && err.stack ? String(err.stack) : '', { home }).slice(0, 3000);
            const kind = scrub(where, { home }).slice(0, 40);
            const key = kind + '|' + message;
            if (seen.has(key)) return false;
            const now = clock();
            while (sent.length && now - sent[0] > HOUR) sent.shift();
            if (sent.length >= LIMIT) return false;
            sent.push(now);
            seen.add(key);
            try {
                // kind: what failed (the place: main, window, studio …), as the site's route names it
                await post({ version, os, kind, where: kind, message, stack });
                return true;
            } catch (_) {
                return false;
            }
        }
    };
}

module.exports = { createReporter, scrub };
