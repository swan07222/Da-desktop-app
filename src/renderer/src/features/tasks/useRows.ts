import { t } from '../../shared/i18n/i18n';
/**
 * The rows of the list, kept fresh: every 3 s the server says what changed and who is uploading. It sends the group's shots only
 * when they changed since the stamp (v) the page has. A row that moved to another tab leaves the list, and the tab counts follow,
 * without reloading the page (that would lose what someone is typing in another row); shots that arrived are offered with a refresh.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { getJson } from '../../shared/lib/api';
import { useConnected, useLiveSoon, usePoll, useReconnect } from '../../shared/lib/live';
import { reload } from '../../app/router';
import { transfersBusy } from '../../shared/ui/Transfers';
import { fmtBytes } from '../../shared/lib/format';
import type { RowData, Strip } from './Row';

/** A result upload (modules/workbench/routes/work.js live.json); ok / text only for the uploader */
type LiveUpload = {
    taskId: string; mine: boolean; validating?: boolean; paused?: boolean; pct: number; memberName: string; size: number; received: number;
    state: 'receiving' | 'queued' | 'checking' | 'done' | 'failed'; ahead: number; ok?: boolean; text: string;
};
type Live = {
    v?: string; phases?: Record<string, string>; states?: Record<string, string>; claims?: Record<string, { state: string; at: string; late: boolean }>;
    taskIds?: string[]; uploads?: LiveUpload[]; counts?: Record<string, number>;
    /** my open shots against the limit (max 0: none), sent with the shots when they changed */
    mine?: { open: number; max: number } | null;
};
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
/** active: the tab on screen. Only it polls and follows the live changes; a hidden one asks once when it is shown again */
export function useRows(org: string, tab: string, base: RowData[], complete = true, production = '', active = true) {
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
    const stamp = useRef(''); // the group's shots as this page last saw them
    const lateSeen = useRef(new Set<string>()); // rows fetched again once their full pay ended
    // biome-ignore lint/correctness/useExhaustiveDependencies: new rows or another group (base, org) start the bookkeeping again (triggers)
    useEffect(() => { others.current.clear(); checking.current.clear(); lateSeen.current.clear(); stamp.current = ''; }, [base, org]);

    // the same array until a row changes: the page sorts and groups it once per change, not on every render
    const rows = useMemo(() => base.filter((r) => !cur.moved[r.id]).map((r) => cur.rows[r.id] ?? r), [base, cur.moved, cur.rows]);
    const now = () => ref.current.base.filter((r) => !ref.current.moved[r.id]).map((r) => ref.current.rows[r.id] ?? r);

    function refresh() {
        if (reloading.current) return;
        reloading.current = true;
        void reload().catch(() => {}).finally(() => { reloading.current = false; });
    }
    // somebody is working in this row: it is left alone until the next round
    function canReplace(r: RowData) {
        const at = document.activeElement;
        const el = document.getElementById(`task-${r.id}`);
        return !el?.contains(at) || Boolean(at?.matches('.js-download[data-task-download]'));
    }
    async function loadRow(r: RowData, phase: string) {
        if (loading.current.has(r.id)) return;
        loading.current.add(r.id);
        // a new list arrived meanwhile: this row belongs to the old one
        const from = ref.current.base;
        try {
            const fresh = await getJson<RowData>(`/${org}/work/tasks/${r.id}/row?tab=${tab}`, { cache: 'no-store' });
            if (ref.current.base !== from || transfersBusy() || !canReplace(r)) return;
            update((l) => ({ rows: { ...l.rows, [r.id]: fresh }, strips: without(l.strips, r.id), notes: without(l.notes, r.id), chips: without(l.chips, r.id) }));
        } catch {
            if (ref.current.base !== from) return;
            update((l) => ({ rows: { ...l.rows, [r.id]: { ...(l.rows[r.id] ?? r), phase } }, chips: { ...l.chips, [r.id]: PHASE_CHIP[phase] || 'idle' } }));
        } finally { loading.current.delete(r.id); }
    }
    /** Bring the rows up to the server's shots; false when some were left for the next round (busy, or someone works in the row) */
    function applyPhases(d: Live) {
        if (reloading.current || transfersBusy()) return false;
        let all = true;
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
            if (!canReplace(r)) { all = false; continue; }
            // it belongs to another tab now: it leaves this list, the counts follow (no reload: other rows keep what is typed in them)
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
        return all;
    }
    /** My shots whose full pay just ended: fetched once so the pay shows the cut (the server no longer sends late when nothing changed) */
    function checkLate() {
        if (reloading.current || transfersBusy()) return;
        const at = Date.now();
        for (const r of now()) {
            if (r.claim !== 'mine' || r.late || !r.claimDue || at < r.claimDue.halfPayAt || lateSeen.current.has(r.id) || !canReplace(r)) continue;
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
                if (u.ok && was && !transfersBusy()) { refresh(); return; }
                // plain words; the server's text (checks, sha256, file names) behind "Details"
                strips[r.id] = { kind: u.ok ? 'done' : 'failed', text: u.ok ? t('workbench.QuickUpload.uploadPassedPlain') : t('workbench.QuickUpload.uploadRefusedPlain'), detail: u.text || '', pct: null, refresh: Boolean(u.ok) };
            } else if (u && u.mine && u.state === 'receiving') {
                if (transfersBusy()) continue; // this tab is sending it: its own progress bar shows it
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
                if (!transfersBusy()) { refresh(); return; }
                strips[r.id] = { kind: 'done', text: t('workbench.useRows.theServerFinishedCheckingYour'), pct: 100, refresh: true };
            } else if (others.current.has(r.id)) {
                // not refreshed by itself: somebody may be working here
                const name = others.current.get(r.id)!;
                others.current.delete(r.id);
                strips[r.id] = { kind: 'done', text: t('workbench.useRows.finishedUploading', { name }), pct: null, lock: name, refresh: true };
            }
        }
        if (Object.keys(strips).length) update((l) => ({ strips: { ...l.strips, ...(strips as Record<string, Strip>) } }));
    }
    async function poll() {
        const started = ref.current.base;
        const since = stamp.current;
        // 项目（A 层）：轮询只问选中项目的变化和计数，页面上的标签页数字才不会回到整组；空 = 全部项目
        const q = new URLSearchParams();
        if (since) q.set('v', since);
        q.set('production', production);
        const query = q.toString();
        const d = await getJson<Live>(`/${org}/work/live.json${query ? `?${query}` : ''}`, { cache: 'no-store' }).catch(() => null);
        if (!d || started !== ref.current.base) return;
        // the stamp moves on only once every row took the change; otherwise the next poll asks for the shots again
        const done = d.phases ? applyPhases(d) : true;
        if (d.v && done) stamp.current = d.v;
        if (d.states || d.counts || d.mine) applyCounts(d);
        checkLate();
        if (d.taskIds) {
            const ids = new Set(d.taskIds);
            const lost = now().filter((r) => !ids.has(r.id) && !ref.current.gone[r.id]);
            if (lost.length) update((l) => ({ gone: { ...l.gone, ...Object.fromEntries(lost.map((r) => [r.id, true as const])) } }));
        }
        if (d.uploads) showUploads(d.uploads);
    }
    // an empty tab polls too: shots that arrive are offered (a poll is cheap when nothing changed). While the live connection
    // is up the server says when the group's shots or uploads change ('work'), so the poll is only a fallback then
    // (every 60 s: a half-open socket still reads as connected, and the server's pings are not visible to the page).
    // While the connection is down the rows are asked for every 30 s (was every 3 s: many open windows asking that often
    // weighed on the site); when it comes back they are asked for once at once, so nothing missed meanwhile stays old
    const connected = useConnected();
    const stale = useRef(false);
    const pollShown = () => { if (active) return poll(); stale.current = true; return undefined; };
    usePoll(poll, active ? (connected ? 60_000 : 30_000) : null);
    useLiveSoon('work', pollShown);
    useReconnect(pollShown);
    // biome-ignore lint/correctness/useExhaustiveDependencies: asks once on mount; usePoll asks after that
    useEffect(() => { if (!document.hidden) void poll(); }, []);
    // biome-ignore lint/correctness/useExhaustiveDependencies: a tab shown again catches up with what changed while hidden
    useEffect(() => { if (active && stale.current && !document.hidden) { stale.current = false; void poll(); } }, [active]);

    return {
        ...cur,
        rows,
        refresh,
        setGone: (id: string) => update((l) => ({ gone: { ...l.gone, [id]: true } })),
        setNote: (id: string, kind: string, text: string) => update((l) => ({ notes: { ...l.notes, [id]: { kind, text } } })),
        /** Downloading takes a shot: shown at once, the server's row follows */
        setMine: (r: RowData) => update((l) => ({ rows: { ...l.rows, [r.id]: { ...(l.rows[r.id] ?? r), claim: 'mine' } } }))
    };
}
