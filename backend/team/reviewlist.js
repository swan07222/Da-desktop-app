'use strict';

// The app's Review screen (channel review.list): uploaded shots waiting for review, for team leaders, reviewers and admins.
// The site's two review desks as page data, one list: /reviewer (the project's reviewers and admins) and /team/review (team
// leaders and team reviewers). A desk that does not let this person in (403, a redirect, not there) is left out; neither: not
// allowed. Each row carries the address of its upload (the desk's own package route, which never claims the shot), for
// studio.review, and its page on the website. The project's desk also lists general tasks (no shot, no video): those are
// reviewed on a website page of their own. Kept apart from Electron so it can be tested with a stub API.

const { ApiError } = require('../net/api');
const { validId } = require('../shared/rules');

const STATUSES = ['pending', 'approved', 'rejected', 'all'];
/** @type {Array<[string, string, (id: string) => string]>} */
const DESKS = [
    ['reviewer', '/reviewer', (t) => `/reviewer/tasks/${t}/package`],
    ['team', '/team/review', (t) => `/team/review/tasks/${t}/package`]
];
/** A general task's review page on the website */
const TASK_PAGE = /^\/work\/review\/[A-Za-z0-9_.:%-]{1,200}$/;

const text = (v, n = 200) => (typeof v === 'string' ? v.slice(0, n) : '');
/** The site's "team → name" when this person may not see the name: "Harbor team → — · name hidden" is "Harbor team · name hidden" */
const whoMade = (v) => v.replace(/ → —(?= · |$)/, '');

/**
 * api: backend/net/api.js; status: 'pending' (default) | 'approved' | 'rejected' | 'all'
 * → { allowed, desks: ['reviewer' | 'team'], items: [{ taskId, code, name, project, worker, org, state, revision, at, desk,
 * file, canReview, busyBy, url, website, general, appeal, waitsOther }], more }. general: a task without a shot, reviewed on
 * the website only; appeal: a second check was asked for, waitsOther: of this person's own return (someone else decides);
 * more: how many there are beyond these (the site gives each desk's first page). Signed out: not allowed, and nothing is
 * asked of the network
 */
async function reviewList(api, status) {
    const st = status === undefined || status === null || status === '' ? 'pending' : String(status);
    if (!STATUSES.includes(st)) throw new ApiError(400, 'bad-request', 'bad status');
    if (!api.signedIn()) return { allowed: false, desks: [], items: [] };
    const desks = [];
    const items = [];
    const seen = new Set();
    let more = 0;
    for (const [desk, base, file] of DESKS) {
        let page;
        try {
            page = await api.page(`${base}?status=${st}`);
        } catch (e) {
            if (e instanceof ApiError && [401, 403, 404].includes(e.status)) continue;
            throw e;
        }
        const props = (page && page.props) || {};
        if (!Array.isArray(props.items)) continue;
        desks.push(desk);
        more += Math.max(0, (Number(props.paged && props.paged.total) || 0) - props.items.length);
        for (const x of props.items) {
            const id = String((x && x.id) || '');
            if (!validId(id) || seen.has(id)) continue;
            seen.add(id);
            const general = x.kind === 'work';
            items.push({
                taskId: id, code: text(x.code, 100), name: text(x.name), project: text(x.project), worker: whoMade(text(x.worker)), org: text(x.org, 100),
                state: text(x.state, 30), revision: Number.isSafeInteger(x.revision) ? x.revision : 0, at: text(x.at, 40), desk,
                file: x.zip !== false, canReview: x.canReview !== false, busyBy: text(x.busyBy, 100), url: file(encodeURIComponent(id)),
                website: general ? (TASK_PAGE.test(text(x.href)) ? x.href : base) : `${base}/tasks/${encodeURIComponent(id)}`,
                general, appeal: Boolean(x.appeal), waitsOther: Boolean(x.waitsOther)
            });
        }
    }
    return desks.length ? { allowed: true, desks, items, more } : { allowed: false, desks, items };
}

module.exports = { whoMade, reviewList };
