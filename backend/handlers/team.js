// @ts-check
'use strict';

// The window asks: team.*, me.scores and review.* (team leaders, reviewers, the tasker's own scores)

const { app } = require('electron');
const { reviewList } = require('../team/reviewlist');
const { createReviewDesk } = require('../team/decide');
const { DAY_RE } = require('../shared/helpers');

module.exports = (ctx) => {
    const { api, teamNow, startDownload, need } = ctx;
    const reviewDesk = createReviewDesk({ api, window: () => ctx.win, app });
    // signing out lets go of the shot being reviewed first (handlers/auth.js)
    ctx.leaveReview = reviewDesk.leave;
    return {
        /**
         * Team now (team leaders and admins): { ok, allowed, fetchedAt, taskers: [{ accountId, name, teamId, studioOpen, taskId,
         * code, step, checking, score, outcome, active, at }] } (at: when the site last heard of them). Live changes come as
         * 'team-now' events with the same shape (and as 'live' { event: 'now' })
         */
        'team.now': async () => teamNow.fetch(),
        /**
         * The team's day (team leaders: their teams; admins: every team): { ok, day, teams: [{ id, name, members: [{ accountId,
         * name, claimed, uploaded, teamPassed, teamReturned, approved, rejected, average }], totals }] }. date: YYYY-MM-DD,
         * none for today. Others get 403 forbidden
         */
        'team.day': async (date) => {
            need(date === undefined || date === null || date === '' || DAY_RE.test(String(date)));
            return api.get(`/api/v1/app/day${date ? `?date=${date}` : ''}`);
        },
        /** The team's day as a CSV file (activity-<day>.csv), saved like other downloads: { id } of the transfer, or { cancelled } */
        'team.dayCsv': async (date, ask) => {
            need(date === undefined || date === null || date === '' || DAY_RE.test(String(date)));
            return startDownload({ urlPath: `/api/v1/app/day.csv${date ? `?date=${date}` : ''}`, name: '', fallbackName: `activity-${date || 'today'}.csv`, ask: Boolean(ask), meta: { day: date || '' } });
        },
        /** The tasker's own scores by week, oldest first: { ok, weeks: [{ week, count, scored, average, studioAverage }] } (weeks 1..26) */
        'me.scores': async (weeks) => {
            const n = weeks === undefined || weeks === null ? 8 : Math.floor(Number(weeks));
            need(Number.isFinite(n) && n >= 1 && n <= 26);
            return api.get(`/api/v1/app/scores?weeks=${n}`);
        },
        /**
         * Uploaded shots waiting for review, for team leaders, reviewers and admins: the site's review desks as data
         * (/reviewer: the project's reviewers and admins; /team/review: team leaders and team reviewers), one list.
         * status: 'pending' (default) | 'approved' | 'rejected' | 'all'. → { allowed, desks: ['reviewer' | 'team'], items: [{
         * taskId, code, name, project, worker, org, state, revision, at, desk, file, canReview, busyBy, url }] } (url: the
         * upload's address for studio.review). allowed: false when neither desk lets this person in (and signed out: no network)
         */
        'review.list': (status) => reviewList(api, status),
        /** One upload to review: what it is, its videos, what was decided before (backend/team/decide.js). desk: 'reviewer' | 'team' */
        'review.open': (desk, taskId) => reviewDesk.open(desk, taskId),
        /** Hold the shot while its screen is open ({ submission, take? }), or let it go ({ release: true }) → { mine, by, away? } */
        'review.lock': (desk, taskId, input) => reviewDesk.lock(desk, taskId, input),
        /** Approve or return it: { status, note, reasons, submission, stamp, marks: [{ image, t, note }], notAttempt } → { message } */
        'review.decide': async (desk, taskId, input) => {
            // an update and "Quit" wait for a decision on its way
            const over = ctx.hold('sending');
            try { return await reviewDesk.decide(desk, taskId, input); } finally { over(); }
        },
    };
};
