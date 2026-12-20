'use strict';

// Team now (team leaders and admins): the taskers' live Studio status, kept here so the screen opens at once and stays
// honest. The list comes from GET /api/v1/app/now; the live socket's 'now' events ({ accountId, …, at } or
// { accountId, studioOpen: false }) change it in place. A person who closed Studio stays in the list as "last seen" (when the
// site last heard of them) until the list is fetched again; every entry carries when it was last heard of (at) and the list
// when it was last fetched (fetchedAt), so the window can say "last seen 4 min ago" and "updated 10 s ago". Kept apart from
// Electron so it can be tested.

const FIELDS = ['accountId', 'name', 'teamId', 'studioOpen', 'taskId', 'code', 'step', 'checking', 'score', 'outcome', 'active', 'at'];

function clean(v, clock) {
    const out = {};
    for (const k of FIELDS) if (v && v[k] !== undefined) out[k] = v[k];
    out.accountId = String(out.accountId || '');
    out.studioOpen = out.studioOpen !== false;
    out.at = typeof out.at === 'string' && !Number.isNaN(Date.parse(out.at)) ? out.at : new Date(clock()).toISOString();
    return out;
}

/** get(): the site's list ({ taskers }); onChange(view): tell the window */
function createTeamNow({ get, onChange = (_status) => {}, clock = Date.now }) {
    const people = new Map();
    let fetchedAt = 0;
    let allowed = null; // null: not known yet; false: this account may not watch (403)

    const view = () => ({
        ok: allowed !== false,
        allowed: allowed !== false,
        fetchedAt: fetchedAt ? new Date(fetchedAt).toISOString() : null,
        taskers: [...people.values()].sort((a, b) => Number(b.studioOpen) - Number(a.studioOpen) || String(a.name || '').localeCompare(String(b.name || '')))
    });

    return {
        /** The list from the site (it drops people it has not heard of for 5 minutes; "last seen" ones stay here until then) */
        async fetch() {
            let out;
            try {
                out = await get();
            } catch (e) {
                if (e && e.status === 403) { allowed = false; people.clear(); return view(); }
                if (people.size || fetchedAt) return { ...view(), stale: true };
                throw e;
            }
            allowed = true;
            fetchedAt = clock();
            const seen = new Set();
            for (const t of Array.isArray(out && out.taskers) ? out.taskers : []) {
                const v = clean(t, clock);
                if (!v.accountId) continue;
                seen.add(v.accountId);
                people.set(v.accountId, v);
            }
            for (const [id, v] of people) if (!seen.has(id) && v.studioOpen) people.delete(id);
            const now = view();
            onChange(now);
            return now;
        },
        /** A live 'now' event */
        event(data) {
            if (!data || typeof data !== 'object' || !data.accountId || allowed === false) return;
            const id = String(data.accountId);
            const had = people.get(id);
            if (data.studioOpen === false) {
                if (!had) return;
                people.set(id, { ...had, studioOpen: false, active: false, checking: false, at: new Date(clock()).toISOString() });
            } else {
                people.set(id, { ...(had || {}), ...clean(data, clock) });
            }
            onChange(view());
        },
        view,
        clear() { people.clear(); fetchedAt = 0; allowed = null; }
    };
}

module.exports = { createTeamNow };
