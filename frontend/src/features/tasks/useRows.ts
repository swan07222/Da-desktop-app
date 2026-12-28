import { t } from '../../shared/i18n/i18n';
/**
 * The rows of the list, kept fresh: the server says what changed and who is uploading (live.json, one request for all the
 * sections: liveFeed.ts), asked when the live connection says the group's shots changed, and every 60 s (30 s while the
 * connection is down) as a fallback. It sends the group's shots only when they changed since the stamp (v) last seen. A row that
 * moved to another tab leaves the list, and the tab counts follow, without reloading the page; for shots that arrived the list is
 * fetched again (TasksPage.tsx Section). What someone types about a shot is in a dialog of its own (RowMenu.tsx), so a row can be renewed at any time.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { getJson } from '../../shared/lib/api';
import { path } from '../../shared/lib/path';
import { useConnected, useLiveSoon, usePoll, useReconnect } from '../../shared/lib/live';
import { createFeeds, type Live, type LiveUpload, type Taker } from './liveFeed';
import { reload } from '../../app/router';
import { movingNow } from '../../shared/lib/moving';
import { fmtBytes } from '../../shared/lib/format';
import { gaveUp } from './rowText';
import type { RowData, Strip } from './rowTypes';

/** The window's live.json feeds (one per work group and project, shared by its sections) */
const feeds = createFeeds((url) => getJson<Live>(url, { cache: 'no-store' }));
// phase → colour of the status, when a row could not be loaded again
const PHASE_CHIP: Record<string, string> = { approved: 'ok', rejected: 'bad', submitted: 'info', taken: 'taken', source: 'idle' };

type Local = {
    base: RowData[];
    rows: Record<string, RowData>;
    strips: Record<string, Strip>;
    gone: Record<string, true>;
    notes: Record<string, { kind: string; text: string }>;
    chips: Record<string, string>;
    /** rows now in another tab (id → that tab): left out of the list */
    moved: Record<string, string>;
    /** the tab counts from the server, once they differ from the page's */
    counts: Record<string, number> | null;
    /** shots now in this tab that the list doesn't have */
    arrived: number;
    /** my open shots against the limit as the server last said (null: as the page was loaded) */
    mine: { open: number; max: number } | null;
};
const empty = (base: RowData[]): Local => ({ base, rows: {}, strips: {}, gone: {}, notes: {}, chips: {}, moved: {}, counts: null, arrived: 0, mine: null });
const without = <T,>(m: Record<string, T>, id: string) => { const c = { ...m }; delete c[id]; return c; };

/** complete: the list holds every shot of this tab (not one page of Approved, not "my fixes"), so others there count as arrived.
 *  production: the project the page is scoped to ('' = every project): counts and changes come for it only */
/** active: the tab on screen. Only it polls and follows the live changes; a hidden one asks once when it is shown again.
 *  again: how this list is fetched again (else the whole page) */
export function useRows(org: string, tab: string, base: RowData[], complete = true, production = '', active = true, again: () => Promise<unknown> = reload) {
    const [state, setState] = useState(() => empty(base));
    // new data from the server: the changes made to the old one are over
    const fresh = useMemo(() => empty(base), [base]);
    const cur = state.base === base ? state : fresh;
    const ref = useRef(cur);
    ref.current = cur;
    const update = (fn: (l: Local) => Partial<Local>) => setState((s) => {
        const l = s.base === ref.current.base ? s : empty(ref.current.base);
        return { ...l, ...fn(l) };
    });
    const others = useRef(new Map<string, string>()); // shot → who was uploading it
    const checking = useRef(new Set<string>()); // own uploads the server is checking
    const loading = useRef(new Set<string>());
    const reloading = useRef(false);
    const lateSeen = useRef(new Set<string>()); // rows fetched again once their full pay ended
    // biome-ignore lint/correctness/useExhaustiveDependencies: new rows or another group (base, org) start the bookkeeping again (triggers)
    useEffect(() => { others.current.clear(); checking.current.clear(); lateSeen.current.clear(); feeds.reset(org, production); }, [base, org]);

    // the same array until a row changes: the page sorts and groups it once per change, not on every render
    const rows = useMemo(() => base.filter((r) => !cur.moved[r.id]).map((r) => cur.rows[r.id] ?? r), [base, cur.moved, cur.rows]);
    const now = () => ref.current.base.filter((r) => !ref.current.moved[r.id]).map((r) => ref.current.rows[r.id] ?? r);

    function refresh() {
        if (reloading.current) return;
        reloading.current = true;
        void again().catch(() => {}).finally(() => { reloading.current = false; });
    }
    /** One row asked for again. phase: what the server says it is now, shown when the row itself does not come ('': nothing is known to have changed) */
    async function loadRow(r: RowData, phase: string) {
        if (loading.current.has(r.id)) return;
        loading.current.add(r.id);
        // a new list arrived meanwhile: this row belongs to the old one
        const from = ref.current.base;
        try {
            const fresh = await getJson<RowData>(path`/${org}/work/tasks/${r.id}/row?tab=${tab}`, { cache: 'no-store' });
            if (ref.current.base !== from) return;
            update((l) => ({ rows: { ...l.rows, [r.id]: fresh }, strips: without(l.strips, r.id), notes: without(l.notes, r.id), chips: without(l.chips, r.id) }));
        } catch {
            if (ref.current.base !== from || !phase) return;
            update((l) => ({ rows: { ...l.rows, [r.id]: { ...(l.rows[r.id] ?? r), phase } }, chips: { ...l.chips, [r.id]: PHASE_CHIP[phase] || 'idle' } }));
        } finally { loading.current.delete(r.id); }
    }
    /** Bring the rows up to the server's shots; false: left for the next round (the whole list is on its way) */
    function applyPhases(d: Live) {
        if (reloading.current) return false;
        const l = ref.current;
        const moved: Record<string, string | null> = {};
        for (const r of l.base.map((x) => l.rows[x.id] ?? x)) {
            const phase = d.phases![r.id];
            if (!phase) continue;
            const st = d.states?.[r.id];
            const away = l.moved[r.id];
            if (away) {
                // back in this tab: show it again, as it is now
                if (st === tab) { moved[r.id] = null; void loadRow(r, phase); }
                continue;
            }
            const claim = d.claims?.[r.id];
            const isMoved = st !== undefined && st !== r.state;
            const other = claim && (claim.state !== r.claim || claim.at !== r.claimAt || claim.late !== r.late);
            if (phase === r.phase && !isMoved && !other) continue;
            // it belongs to another tab now: it leaves this list, the counts follow
            if (isMoved) moved[r.id] = st!;
            else void loadRow(r, phase);
        }
        if (Object.keys(moved).length) {
            update((x) => {
                const next = { ...x.moved };
                for (const [id, to] of Object.entries(moved)) { if (to) next[id] = to; else delete next[id]; }
                return { moved: next };
            });
        }
        return true;
    }
    /** My shots whose full pay just ended: fetched once so the pay shows the cut (the server no longer sends late when nothing changed) */
    function checkLate() {
        if (reloading.current) return;
        const at = Date.now();
        for (const r of now()) {
            if (r.claim !== 'mine' || r.late || !r.claimDue || at < r.claimDue.halfPayAt || lateSeen.current.has(r.id)) continue;
            lateSeen.current.add(r.id);
            void loadRow(r, r.phase);
        }
    }
    /** Shots in this tab the list doesn't have, and the tab counts */
    function applyCounts(d: Live) {
        const l = ref.current;
        const have = new Set(l.base.map((r) => r.id));
        const arrived = complete && d.states ? Object.entries(d.states).filter(([id, st]) => st === tab && !have.has(id)).length : l.arrived;
        const counts = d.counts && JSON.stringify(d.counts) !== JSON.stringify(l.counts) ? d.counts : l.counts;
        const mine = d.mine && (d.mine.open !== l.mine?.open || d.mine.max !== l.mine?.max) ? d.mine : l.mine;
        if (arrived !== l.arrived || counts !== l.counts || mine !== l.mine) update(() => ({ arrived, counts, mine }));
    }
    function showUploads(list: LiveUpload[]) {
        const by = new Map(list.map((u) => [u.taskId, u]));
        const strips: Record<string, Strip | null> = {};
        for (const r of now()) {
            const u = by.get(r.id);
            const finished = u && (u.state === 'done' || u.state === 'failed');
            if (u && u.mine && u.validating) {
                // all arrived: waiting for one of the two check slots, then being checked
                const text = u.state === 'queued' ? (u.ahead ? t('workbench.useRows.waitingAhead', { n: u.ahead }) : t('workbench.useRows.waitingNext'))
                    : t('workbench.useRows.yourUploadArrivedTheServer');
                strips[r.id] = { kind: 'checking', text, pct: null };
                checking.current.add(r.id);
            } else if (u && u.mine && finished) {
                const was = checking.current.delete(r.id);
                // passed: the shot moves to "In review", so the list is loaded again
                if (u.ok && was) { refresh(); return; }
                // the site tells about a finished upload for a while: old news on a shot that was returned since
                if (u.ok && r.state !== 'review') { if (ref.current.strips[r.id]) strips[r.id] = null; continue; }
                // plain words; the server's text (checks, sha256, file names) behind "Details"
                strips[r.id] = { kind: u.ok ? 'done' : 'failed', text: u.ok ? t('workbench.QuickUpload.uploadPassedPlain') : t('workbench.QuickUpload.uploadRefusedPlain'), detail: u.text || '', pct: null };
            } else if (u && u.mine && u.state === 'receiving') {
                if (movingNow()[r.id]?.up) continue; // this PC is sending it: the row's own button shows it
                const bytes = u.size ? ` · ${fmtBytes(u.received)} / ${fmtBytes(u.size)}` : '';
                strips[r.id] = u.paused
                    ? { kind: 'other', text: t('workbench.useRows.yourUploadStopped', { pct: u.pct }) + bytes, pct: u.pct, paused: true }
                    : { kind: 'other', text: t('workbench.useRows.uploadingFromAnotherTabOr', { pct: u.pct }) + bytes, pct: u.pct };
            } else if (u && !finished) {
                const name = u.memberName || t('workbench.useRows.anotherGroupMember');
                const label = u.mine ? t('workbench.useRows.uploadingFromAnotherTabOr', { pct: u.pct })
                    : u.validating ? t('workbench.useRows.uploadedItTheServerIs', { name })
                        : (u.paused ? t('workbench.useRows.isUploadingPaused', { name, pct: u.pct }) : t('workbench.useRows.isUploading', { name, pct: u.pct }));
                strips[r.id] = { kind: 'other', text: label + (u.size ? ` · ${fmtBytes(u.received)} / ${fmtBytes(u.size)}` : ''), pct: u.pct, paused: Boolean(u.paused), lock: name };
                others.current.set(r.id, name);
            } else if (checking.current.has(r.id)) {
                checking.current.delete(r.id);
                refresh();
                return;
            } else if (others.current.has(r.id)) {
                // not refreshed by itself: somebody may be working here
                const name = others.current.get(r.id)!;
                others.current.delete(r.id);
                strips[r.id] = { kind: 'done', text: t('workbench.useRows.finishedUploading', { name }), pct: null, lock: name, refresh: true };
            }
        }
        if (Object.keys(strips).length) update((l) => ({ strips: { ...l.strips, ...(strips as Record<string, Strip>) } }));
    }
    /** One answer of the shared feed: false when some rows were left for the next round (the stamp waits for them) */
    function take(d: Live): boolean {
        const done = d.phases ? applyPhases(d) : true;
        if (d.states || d.counts || d.mine) applyCounts(d);
        checkLate();
        if (d.taskIds) {
            const ids = new Set(d.taskIds);
            for (const id of gaveUp) if (ids.has(id)) gaveUp.delete(id); // (here again, or still)
            const out = now().filter((r) => !ids.has(r.id) && !ref.current.gone[r.id]);
            const mine = out.filter((r) => gaveUp.has(r.id));
            const lost = out.filter((r) => !gaveUp.has(r.id));
            if (mine.length) update((l) => ({ moved: { ...l.moved, ...Object.fromEntries(mine.map((r) => [r.id, 'gone'])) } }));
            if (lost.length) update((l) => ({ gone: { ...l.gone, ...Object.fromEntries(lost.map((r) => [r.id, true as const])) } }));
        }
        if (d.uploads) showUploads(d.uploads);
        return done;
    }
    // every section takes each answer (a hidden tab stays current too); the tab on screen is the one that asks: while the live
    // connection is up the server says when the group's shots or uploads change ('work'), so the timer is only a fallback then
    // (every 60 s: a half-open socket still reads as connected, and the server's pings are not visible to the page). While the
    // connection is down the rows are asked for every 30 s; when it comes back they are asked for once at once
    const taker = useRef<Taker['current']>(take);
    taker.current = take;
    const poll = () => feeds.poll(org, production);
    // biome-ignore lint/correctness/useExhaustiveDependencies: joins the group's feed (and asks once, shared by the sections mounted together)
    useEffect(() => {
        const off = feeds.join(org, production, taker);
        if (!document.hidden) void feeds.poll(org, production);
        return off;
    }, [org, production]);
    const connected = useConnected();
    const pollShown = () => (active ? poll() : undefined);
    usePoll(poll, active ? (connected ? 60_000 : 30_000) : null);
    useLiveSoon('work', pollShown);
    useReconnect(pollShown);

    return {
        ...cur,
        rows,
        refresh,
        /** Someone looks closely at one row, whose state nobody announces (a reviewer has opened it, or left it) */
        reread: (r: RowData) => void loadRow(r, ''),
        setGone: (id: string) => update((l) => ({ gone: { ...l.gone, [id]: true } })),
        setNote: (id: string, kind: string, text: string) => update((l) => ({ notes: { ...l.notes, [id]: { kind, text } } })),
        /** Downloading takes a shot: shown at once, the server's row follows */
        setMine: (r: RowData) => update((l) => ({ rows: { ...l.rows, [r.id]: { ...(l.rows[r.id] ?? r), claim: 'mine' } } }))
    };
}
