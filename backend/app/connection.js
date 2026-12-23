// @ts-check
'use strict';

/**
 * The site could not be reached while signed in: the window shows one quiet banner ('net' { online: false }) and works on
 * from what it has (Studio, the chats kept here); the app looks again every 30 s (then every 2 min), and says when it is
 * back. Signed out nothing is looked for (no network at all)
 */
function createConnection({ api, live, onChange }) {
    let online = true;
    let netTimer = null;
    let netTries = 0;
    function setOnline(v) {
        if (online === v) return;
        online = v;
        onChange(v);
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

    return { online: () => online, setOnline };
}

module.exports = { createConnection };
