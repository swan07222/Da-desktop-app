// @ts-check
'use strict';

// Small rules kept apart from Electron so they can be tested (test/rules.test.js).

/** A link the person clicked (a notice's address, a link in a message): web links open in their own browser, nothing else */
function externalUrl(url, site = '') {
    let u;
    try { u = new URL(String(url || ''), site || undefined); } catch (_) { return ''; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:' && u.protocol !== 'mailto:') return '';
    if (u.username || u.password) return '';
    return u.href;
}

/** An id from the window for a site address part (conversation, shot, brief, upload): plain characters only */
const ID_RE = /^[A-Za-z0-9_.:-]{1,120}$/;
const validId = (v) => typeof v === 'string' && ID_RE.test(v) && v !== '.' && v !== '..';

/** The workbench address of one task: what is done with it (claim, download, uploads) goes under this */
const taskPath = (org, taskId) => `/${encodeURIComponent(org)}/work/tasks/${encodeURIComponent(taskId)}`;
/** The same task on the team's review desk: a leader hands in a fix of their own there */
const teamTaskPath = (taskId) => `/team/review/tasks/${encodeURIComponent(taskId)}`;

/** The tray's text for an unread count */
const badgeText = (n) => (n > 99 ? '99+' : n > 0 ? String(n) : '');

/** "1.10.0" vs "1.9.3": < 0, 0, > 0 */
function compareVersions(a, b) {
    const pa = String(a).split('.').map(Number);
    const pb = String(b).split('.').map(Number);
    for (let i = 0; i < 3; i++) {
        const d = (pa[i] || 0) - (pb[i] || 0);
        if (d) return d;
    }
    return 0;
}

// ---------- Site addresses the window may use ----------
// The app is a focused desktop app (messages, tasks, Studio, meetings, team now, settings); every other site page opens in the
// person's browser. So the window may name only the addresses these screens use, each checked against the lists below, and
// the address itself is strict too: a path on this site only (no host, no "//", no backslash, no "..", no encoded slash, dot
// or backslash, no control characters, plain path characters), within size limits. S: one plain path part (an id), N: a number.
const S = '[A-Za-z0-9_.:-]{1,120}';
const N = '\\d{1,9}';
const re = (src) => new RegExp('^' + src + '$');

/** Longest address (path and query) the window may name; a "download all" lists up to 500 shot ids in its query */
const MAX_URL = 20_000;
const MAX_PATH = 1000;
/** One path part: letters, digits and the characters URLs leave as they are, or percent escapes */
const PART = /^(?:[A-Za-z0-9_.~!$&'()*+,;=:@-]|%[0-9A-Fa-f]{2}){1,300}$/;

/** Workbench tabs (the tasks screen: to do, returned, uploaded, done …) */
const TABS = '(?:fix|review|approved|final|completed)';
const SITE = {
    /** pages shown in the app (GET, as page data) */
    page: [
        re('/chat'), re(`/chat/c/${S}`), re('/briefs'), re(`/briefs/${S}`), re('/documents'),
        // one shot, wherever it is now: the site leads on to its tab
        re(`/work/shot/${S}`),
        re('/notices'), re(`/${S}/work`), re(`/${S}/work/${TABS}`), re(`/${S}/work/claim`), re(`/${S}/work/tasks/${S}`),
        // a general project's tasks and one of them; my plan and pay; a client's projects, one package, and a general project's work
        re('/work'), re(`/work/items/${S}`), re('/plan'), re('/earnings'), re('/client'), re(`/client/projects/${S}`), re('/client/work'),
        // the person's help conversation (the site leads on to it)
        re('/chat/help'),
        // meeting rooms (calls): the list and one room
        re('/meet'), re(`/meet/${S}`),
        // the review desks as data (the app's Review screen: review.list reads them; the window draws its own list)
        re('/reviewer'), re('/team/review')
    ],
    /** forms the pages send (POST, answered with a page) */
    form: [
        re(`/${S}/work/claim`), re(`/${S}/work/tasks/${S}/(?:claim|withdraw|appeal)`),
        re(`/briefs/${S}/feedback`), re(`/notices/${S}/ack`), re('/documents/guide/read'), re(`/documents/${S}/read`),
        re('/work/(?:agree|next|my-hours)'), re(`/work/items/${S}/(?:claim|release|time|talk)`), re('/plan'),
        re(`/client/projects/${S}/decision`), re('/client/work/(?:accept-all|files)'), re(`/client/work/${S}/decide`)
    ],
    /** JSON calls, by method */
    GET: [
        re('/chat/api/(?:conversations|people|quick-replies|unread|search|shots|reactions)'), re(`/chat/api/c/${S}/messages(?:/${N})?`),
        // the chat's icons and GIFs: the list of them
        re('/static/chat-art/pack\\.json'),
        re('/notices/api/pending'), re(`/${S}/work/live\\.json`), re(`/${S}/work/api/v1/deadlines`), re(`/${S}/work/tasks/${S}/(?:row|can-download\\.json|qc)`),
        // the answer of a hand-in's check that takes long; a text file of a task, read in the page
        re(`/work/jobs/${S}`), re(`/work/items/${S}/file/(?:source|v${N})/${N}`), re(`/client/work/${S}/file/${N}`),
        // calls and meetings, and the e-mail about unread messages
        re('/chat/api/calls'), re(`/chat/api/calls/${S}/chat`), re('/meet/api/rooms'), re(`/meet/api/r/${S}`),
        re(`/meet/api/rooms/${S}/notes/${S}`), re('/account/api/chat-mail'),
        // team now: the taskers' live situation (team leaders and admins)
        re('/api/v1/app/now'),
        // what the site has (meetings), the team's day (leaders and admins)
        re('/api/v1/app/features'), re('/api/v1/app/day'),
        // teams, trial clips, the newcomer checklist and Projects (the app's own screens)
        re('/api/v1/teams(?:/mine|/requests)?'), re(`/api/v1/teams/${S}`), re(`/api/v1/teams/${S}/members/${S}/claims`),
        re('/api/v1/trials/(?:mine|team)'), re('/api/v1/onboarding'), re('/api/v1/hall'), re(`/api/v1/hall/${S}`)
    ],
    POST: [
        re(`/chat/api/c/${S}/(?:read|hide|typing|messages)`), re(`/chat/api/c/${S}/messages/${N}/(?:edit|recall|delete|translate|react|forward)`),
        re('/chat/api/(?:direct|ask-about-shot|groups)'), re(`/notices/${S}/ack\\.json`),
        re(`/${S}/work/tasks/${S}/source/start`),
        // the client's white-model QC on my uploaded package (GET reads the result, POST starts it)
        re(`/${S}/work/tasks/${S}/qc`),
        // check my files of a general project's task, or hand them in
        re(`/work/items/${S}/(?:check|submit)`),
        re(`/chat/api/c/${S}/call`),
        // group chats: invite, take someone out (the owner), leave, rename
        re(`/chat/api/c/${S}/(?:members|leave|rename)`), re(`/chat/api/c/${S}/members/${S}/remove`),
        re(`/chat/api/calls/${S}/(?:join|leave|decline|chat|invite|lang|captions|admit|remove|mute|lock|end)`),
        re(`/meet/api/r/${S}/(?:join|cancel)`), re('/meet/api/rooms'), re(`/meet/api/rooms/${S}/(?:edit|delete)`),
        // teams: invite, answer, ask, members; trials; Projects; and the account with exactly this name (chat)
        re(`/api/v1/teams/${S}/invites(?:/${S}/cancel)?`), re(`/api/v1/teams/invites/${S}/(?:accept|decline)`),
        re(`/api/v1/teams/${S}/requests(?:/${S}/(?:cancel|accept|decline))?`), re(`/api/v1/teams/${S}/members/${S}/(?:remove|release|reviewer)`),
        re('/api/v1/trials/(?:release|withdraw|end)'), re('/api/v1/hall'), re(`/api/v1/hall/${S}(?:/(?:close|delete|answer))?`), re('/chat/api/find'),
        // opt-in error reports (the main process sends them; scrubbed)
        re('/api/v1/app/errors')
    ],
    PUT: [re('/chat/api/quick-replies'), re('/account/api/chat-mail')],
    /** files saved to disk as a download (also what studio.review may be pointed at) */
    file: [
        re(`/${S}/work/tasks/${S}/(?:download|package|repair-download|comparison|result|sha256|source)`), re(`/${S}/work/download-all\\.zip`), re('/work/tasker-kit\\.zip'),
        re(`/briefs/${S}/file/[A-Za-z]{1,20}/${N}`), re(`/chat/files/${S}/${N}`), re(`/notices/${S}/file/${N}`), re(`/documents/${S}/file`),
        // a task's uploaded work for review: the dispatch review's result and a file inside it, the team review's package
        re(`/dispatch/projects/${S}/tasks/${S}/result(?:/entry)?`), re(`/team/review/tasks/${S}/package`),
        // the project reviewer's copy of the upload (never claims the shot), and the team's day as a CSV
        re(`/reviewer/tasks/${S}/package`), re('/api/v1/app/day\\.csv'),
        // files of a general project's task, a pay statement, a client's deliveries
        re(`/work/items/${S}/file/(?:source|v${N})/${N}`), re(`/earnings/statements/${S}/download`),
        re(`/client/projects/${S}/delivery(?:/(?:unfinished|abandoned))?`), re(`/client/work/${S}/file/${N}`), re('/client/work/delivery\\.zip'),
        re(`/api/v1/hall/${S}/files/${S}`)
    ],
    /** pictures and videos shown inside the window (app://m3d/… answered from the site) */
    media: [
        re(`/${S}/work/tasks/${S}/(?:thumb|preview|source|comparison|result/white|marks/${S})`),
        re(`/briefs/${S}/(?:file|thumb)/[A-Za-z]{1,20}/${N}`), re(`/chat/files/${S}/${N}`), re(`/avatar/${S}`),
        re(`/(?:dispatch/projects/${S}/tasks|client/projects/${S}/shots)/${S}/thumb`), re('/static/(?:img|media)/[A-Za-z0-9_.-]{1,120}'),
        re('/static/chat-art/(?:e/[a-z0-9_-]{1,80}\\.webp|g/[a-z0-9_-]{1,80}\\.gif)'),
        // reviewing an upload: its comparison video, the client's clip and the frames marked earlier, on both desks
        re(`/(?:reviewer|team/review)/tasks/${S}/(?:compare|source|marks/${S})`),
        re(`/work/items/${S}/(?:file/(?:source|v${N})/${N}|marks/${S})`), re(`/client/projects/${S}/shots/${S}/preview`), re(`/client/work/${S}/file/${N}`)
    ]
};

/**
 * A site address from the window, checked: kind 'page' | 'form' | 'file' | 'media' or a method ('GET' | 'POST' | 'PUT').
 * Returns the path with its query ('' when the address is not one the window may use). Only the site's own paths: no host,
 * no "..", no encoded slashes.
 */
function sitePath(kind, url) {
    const list = Object.hasOwn(SITE, kind) ? SITE[kind] : null;
    if (!list || typeof url !== 'string' || url.length > MAX_URL || !url.startsWith('/') || url.startsWith('//')
        || /[\\\s\x00-\x1f\x7f]/.test(url)) return '';
    let u;
    try { u = new URL(url, 'http://x'); } catch (_) { return ''; }
    if (u.origin !== 'http://x' || u.username || u.password || /%2f|%5c|%2e|%00/i.test(u.pathname)) return '';
    const p = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : u.pathname;
    if (p.length > MAX_PATH || p.includes('//')) return '';
    if (p.split('/').slice(1).some((x) => x === '.' || x === '..' || !PART.test(x))) return '';
    // the address must stay the one asked for: a path URL() rewrote ("/a/./b") is not taken
    if (url.split(/[?#]/)[0].replace(/\/+$/, '') !== p) return '';
    return list.some((r) => r.test(p)) ? p + u.search : '';
}

module.exports = { externalUrl, validId, taskPath, teamTaskPath, badgeText, compareVersions, sitePath };

