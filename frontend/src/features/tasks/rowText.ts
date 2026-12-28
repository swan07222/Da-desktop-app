import { t } from '../../shared/i18n/i18n';
import { errorText } from '../../shared/lib/errorText';
import { fmtCnyMinor, fmtDue, fmtTime } from '../../shared/lib/format';
import type { RowData } from './rowTypes';

export const HOUR = 3600e3;

/** Its full-pay time is over: as the site says (late), or by the clock since it was asked */
export const isLate = (r: Pick<RowData, 'late' | 'claimDue'>, now: number) => Boolean(r.claimDue) && (r.late || now >= r.claimDue!.halfPayAt);
/** My unsubmitted shot past its full-pay time: the moment the pay drops, as in the countdown */
export const isOverdue = (r: RowData, now: number) => r.claim === 'mine' && r.state === 'todo' && !r.test && isLate(r, now);

/** The film or project a task belongs to: its name without the code at its end ("Canyon · T002"), which is shown on its own */
export const filmOf = (r: Pick<RowData, 'code' | 'name'>) => (r.code && r.name.endsWith(` · ${r.code}`) ? r.name.slice(0, -r.code.length - 3) : r.name);

export const memberOf = (r: RowData) => r.claimName || t('workbench.Row.notTakenYet');

/**
 * The time that matters for this shot: my fix's deadline, the end of my full pay (a test shot: its release), else the shot's own
 * due date; 0 when nothing counts down (uploaded, approved, a fix waiting for a second check, a claim whose clock has not started)
 */
export function dueOf(r: RowData): number {
    if (r.state !== 'todo' && r.state !== 'fix') return 0;
    if (r.claim === 'mine' && r.state === 'fix') return r.next?.kind === 'appeal' ? 0 : r.fixDue || r.dueMs;
    if (r.claim === 'mine' && r.claimDue && !r.clockWaits) return r.test ? r.claimDue.releaseAt || 0 : r.claimDue.halfPayAt;
    return r.dueMs;
}

/** "Half pay: full pay ended Dec 11 14:30; marked not a real attempt by Li": '' when nothing is known */
export function halfWhy(r: Pick<RowData, 'halfReasons'>) {
    const parts = (r.halfReasons || []).map((x) => (x.kind === 'late' ? (x.retaken ? t('workbench.Row.halfWhyRetaken') : x.at ? t('workbench.Row.halfWhyLateAt', { time: fmtTime(x.at) }) : t('workbench.Row.halfWhyLate'))
        : x.kind === 'returned' ? t('workbench.Row.halfWhyReturned', { n: x.n })
            : x.by ? t('workbench.Row.halfWhyNotAttemptBy', { name: x.by, time: x.at ? fmtTime(x.at) : '' }) : t('workbench.Row.halfWhyNotAttempt')));
    return parts.length ? t('workbench.Row.halfWhy', { why: parts.join('; ') }) : '';
}

/** Shots this person gave up here: they leave the lists without a word (nobody took them away) */
export const gaveUp = new Set<string>();
export const giveUpDone = (id: string, done: boolean) => { if (done) gaveUp.add(id); else gaveUp.delete(id); };

/** One way to give my task up: action for the site, where it goes, what it costs (this round's review fees, RMB fen) */
export type GiveUp = { action: 'release' | 'abandon'; fee: number };
/**
 * How I may give this task up, as the site says it (giveUp: back to the group, or to the people who repair). An older site named both
 * ways apart, each with its fee
 */
export function giveUpsOf(r: Pick<RowData, 'state' | 'claim' | 'giveUp' | 'giveUpFeeMinor' | 'canAbandon' | 'abandonFeeMinor' | 'releaseFeeMinor'>): GiveUp[] {
    if (r.giveUp !== undefined) return r.giveUp ? [{ action: r.giveUp === 'repair' ? 'abandon' : 'release', fee: r.giveUpFeeMinor || 0 }] : [];
    const out: GiveUp[] = [];
    if (r.claim === 'mine' && (r.state === 'todo' || r.state === 'fix')) out.push({ action: 'release', fee: r.state === 'fix' ? r.releaseFeeMinor || 0 : 0 });
    if (r.canAbandon) out.push({ action: 'abandon', fee: r.abandonFeeMinor || 0 });
    return out;
}

/** What giving it up does, said before it happens: where it goes, what it costs, and that full pay does not wait (task-policy.js newClaim) */
export function giveUpText(g: GiveUp, r: Pick<RowData, 'test' | 'clockWaits'> & { claimDue?: { halfPayAt: number } | null }) {
    const cost = g.fee ? t('workbench.Row.giveUpFee', { fee: fmtCnyMinor(g.fee) }) : t('workbench.Row.giveUpFree');
    if (g.action === 'abandon') return `${t('workbench.Row.giveUpRepair')} ${cost}`;
    const base = `${t('workbench.Row.giveUpGroup')} ${cost}`;
    const d = r.claimDue;
    if (g.fee || r.test || !d || r.clockWaits) return base;
    return `${base} ${Date.now() < d.halfPayAt ? t('workbench.Row.releaseHalfAfter', { time: fmtDue(d.halfPayAt) }) : t('workbench.Row.releaseAlreadyHalf')}`;
}

/** "2 h 5 min" from now; never below one minute */
export function leftText(ms: number) {
    const min = Math.max(1, Math.ceil(ms / 60000));
    const h = Math.floor(min / 60);
    if (!h) return t('workbench.Row.leftM', { m: min });
    return min % 60 ? t('workbench.Row.leftHm', { h, m: min % 60 }) : t('workbench.Row.leftH', { h });
}

/** A task "download all" left out, and why: as a refused call says it */
export type Left = { taskId: string; name: string; status?: number; code?: string; message?: string; zh?: string; en?: string };
/** Why tasks were left out, each reason once with the shots it is for (the first few) */
export function leftOut(failed: Left[]) {
    const by = new Map<string, string[]>();
    for (const x of failed) { const why = errorText(x); by.set(why, [...(by.get(why) || []), x.name || x.taskId]); }
    return [...by].map(([why, codes]) => `${codes.slice(0, 5).join(', ')}${codes.length > 5 ? ' …' : ''}: ${why}`).join(' ');
}
