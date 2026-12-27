// @ts-check
'use strict';

const { codeOf } = require('../net/why');

/** The same trouble is written to the log once, and again after this long */
const LOG_AGAIN_MS = 60 * 60e3;

/**
 * The site could not be reached while signed in: the window shows one quiet banner ('net' { online: false }) and works on
 * from what it has (Studio, the chats kept here); the app looks again every 30 s (then every 2 min), and says when it is
 * back. Signed out nothing is looked for (no network at all). onChange(online, words): words that help with this trouble
 * ({ zh, en }: a wrong clock, a proxy …), null when there are none; log(text): what really went wrong
 * @param {{ api: any, live: any, onChange: (online: boolean, words: { zh: string, en: string } | null) => void, log?: (text: string) => void }} options
 */
function createConnection({ api, live, onChange, log = (_text) => {} }) {
    let online = true;
    let words = /** @type {{ zh: string, en: string } | null} */ (null);
    let netTimer = null;
    let netTries = 0;
    let noted = { code: '', at: 0 };
    /** A connection that could not be made (an ApiError, or the live socket's own error) */
    function trouble(err) {
        const code = `${err.why || ''} ${codeOf(err)}`.trim() || 'network';
        if (code === noted.code && Date.now() - noted.at < LOG_AGAIN_MS) return;
        noted = { code, at: Date.now() };
        let last = err;
        while (last.cause && typeof last.cause === 'object') last = last.cause;
        log(`the site could not be reached (${code}): ${last.message || last}`);
    }
    function setOnline(v, err = /** @type {any} */ (null)) {
        const says = !v && err && err.zh && err.en ? { zh: err.zh, en: err.en } : null;
        const same = Boolean(says) === Boolean(words) && (!says || (words && says.en === words.en));
        if (online === v && same) return;
        const before = online;
        online = v;
        words = says;
        onChange(v, words);
        if (before === v) return;
        clearTimeout(netTimer);
        netTries = 0;
        if (!v) lookForSite();
    }
    function lookForSite() {
        clearTimeout(netTimer);
        netTimer = setTimeout(async () => {
            if (online || !api.signedIn()) return;
            netTries++;
            try { await api.get('/api/v1/auth/me', { timeoutMs: 10_000 }); setOnline(true); live.poke(); } catch (e) { if (e && e.status !== 0) setOnline(true); else lookForSite(); }
        }, netTries < 4 ? 30_000 : 120_000);
        if (netTimer.unref) netTimer.unref();
    }

    return { online: () => online, words: () => words, setOnline, trouble };
}

module.exports = { createConnection };
