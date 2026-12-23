import { t } from '../../shared/i18n/i18n';
import { fmtCnyMinor, fmtTime } from '../../shared/lib/format';
import type { RowData } from './rowTypes';

export const HOUR = 3600e3;

/** My unsubmitted shot past its full-pay time: the server's clock (claimDue), the moment the pay drops, as in the countdown */
export const isOverdue = (r: RowData, now: number) => r.claim === 'mine' && r.state === 'todo' && !r.test && Boolean(r.claimDue) && now >= r.claimDue!.halfPayAt;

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
    const parts = (r.halfReasons || []).map((x) => (x.kind === 'late' ? (x.at ? t('workbench.Row.halfWhyLateAt', { time: fmtTime(x.at) }) : t('workbench.Row.halfWhyLate'))
        : x.kind === 'returned' ? t('workbench.Row.halfWhyReturned', { n: x.n })
            : x.by ? t('workbench.Row.halfWhyNotAttemptBy', { name: x.by, time: x.at ? fmtTime(x.at) : '' }) : t('workbench.Row.halfWhyNotAttempt')));
    return parts.length ? t('workbench.Row.halfWhy', { why: parts.join('; ') }) : '';
}

/** The abandon confirm, naming the review fees the owner bears (RMB fen from the server) */
export const abandonText = (r: Pick<RowData, 'abandonFeeMinor'>) => t('workbench.Row.abandonConfirmFee', { fee: fmtCnyMinor(r.abandonFeeMinor || 0) });

/** Releasing my rejected shot charges this round's review fees: the confirm says how much */
export const releaseFixText = (r: Pick<RowData, 'releaseFeeMinor'>) => (r.releaseFeeMinor ? t('workbench.Row.releaseFixConfirm', { fee: fmtCnyMinor(r.releaseFeeMinor) }) : t('workbench.Row.releaseConfirm'));

/** The release confirm: taking the shot back after full pay ends keeps half pay (task-policy.js newClaim) */
export function releaseText(r: Pick<RowData, 'test' | 'clockWaits'> & { claimDue?: { halfPayAt: number } | null }) {
    const base = t('workbench.Row.releaseConfirm');
    const d = r.claimDue;
    if (r.test || !d || r.clockWaits) return base;
    return Date.now() < d.halfPayAt ? `${base} ${t('workbench.Row.releaseHalfAfter', { time: fmtTime(d.halfPayAt) })}` : `${base} ${t('workbench.Row.releaseAlreadyHalf')}`;
}

/** "2 h 5 min" from now; never below one minute */
export function leftText(ms: number) {
    const min = Math.max(1, Math.ceil(ms / 60000));
    const h = Math.floor(min / 60);
    if (!h) return t('workbench.Row.leftM', { m: min });
    return min % 60 ? t('workbench.Row.leftHm', { h, m: min % 60 }) : t('workbench.Row.leftH', { h });
}
