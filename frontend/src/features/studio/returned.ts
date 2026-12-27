// The shots on this PC that the website returned. A shot's folder learns of a return only when "Fix" brings the reviewer's words
// (backend/work/tostudio.js), so the Studio page asks the site: when it opens, when the group's shots change, when the site is back
import { useEffect, useRef, useState } from 'react';
import { call, type StudioShot } from '../../shared/lib/bridge';
import { useStable } from '../../shared/lib/hooks';
import { useLiveSoon, useReconnect } from '../../shared/lib/live';
import { account } from '../session/session';
import type { RowData } from '../tasks/rowTypes';

type Rows = Record<string, RowData>;
const NONE: Rows = {};

/** The tasks returned to this person, by their id (on: somebody is signed in, and a shot here is of a website task) */
export function useReturned(on: boolean): Rows {
    const [rows, setRows] = useState(NONE);
    const turn = useRef(0);
    const load = useStable(async () => {
        const mine = (turn.current += 1);
        if (!on) return;
        try {
            const page = await call<{ props?: { rows?: RowData[] } } | null>('work.page', 'fix');
            const back = (page?.props?.rows ?? []).filter((r) => r.state === 'fix' && (r.claim === undefined || r.claim === 'mine'));
            if (mine === turn.current) setRows(Object.fromEntries(back.map((r) => [r.id, r])));
        } catch { /* what was known stays; asked again with the next change */ }
    });
    useEffect(() => { void load(); return () => { turn.current += 1; }; }, [on, load]);
    useLiveSoon('work', load);
    useReconnect(load);
    return on ? rows : NONE;
}

/** The returned task a shot is of (not one taken from a review desk, nor of another work group) */
export const returnedOf = (rows: Rows, s: StudioShot) =>
    (s.site && !s.site.desk && (!s.site.org || s.site.org === account()?.orgId) && rows[s.site.taskId]) || null;

/** This return's words are in the shot already ("Fix" was pressed) */
export const broughtBack = (s: StudioShot, r: RowData) => Boolean(s.site?.returnedAt) && s.site?.returnedAt === String(r.review?.at || '');

/** What the site says of the return: the reasons, then what was written (or the words at the first marked frame) */
export const returnWords = (r: RowData) =>
    [r.review?.reasons, (r.review?.note ?? []).map((p) => p.text).join('').trim() || r.review?.marks?.[0]?.note].filter(Boolean).join('\n');
