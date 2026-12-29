import type { History, Mark, NotePart } from '../../shared/ui/review';

/** backend/src/app/pages/_work.js */
export type RowData = {
    id: string; code: string; name: string; file: string; size: number; project: string; projectId: string; projectAt: number; folder: string;
    /** 项目（productions）：任务包之上的一层 */
    productionId: string; production: string;
    /** the client (客户) this shot's project belongs to: shown in the row and used by the client filter / grouping */
    clientId: string; client: string;
    state: 'todo' | 'fix' | 'review' | 'approved' | 'final'; final?: boolean; phase: string; test: boolean;
    /** a newcomer's sample clip (shots/samples.js): practice, unpaid */
    sample?: boolean;
    /** whose trial copy this is, when it is not mine (super admins are sent them): view only */
    trialOf?: string; repair: boolean; next: { kind: string; text: string; movesAt?: number | null } | null;
    claim: 'none' | 'mine' | 'other'; claimName: string; claimAt: string; takenAt: number; takenBy: string;
    video: boolean; thumb: boolean; durationSec: number;
    /** the pay in RMB fen (null: not shown to me) */
    payMinor: number | null; halfPay: boolean;
    /** inspection fees taken from the pay, RMB fen: base − fee = pay exactly */
    fees?: { count: number; base: number; fee: number; pay: number } | null;
    /** why the pay is halved: late (at: the late upload, or when full pay ended), returned (n times), notAttempt (by whom, when) */
    /** retaken: full pay was over already when they took the shot again (older sites do not say) */
    halfReasons?: { kind: 'late' | 'returned' | 'notAttempt'; at: number | null; n: number; by: string; retaken?: boolean }[];
    /** a free shot: hours of full pay after taking it */
    fullPayHours?: number | null;
    /** my last upload was refused by the check and nothing newer was handed in */
    refused?: { at: string; text: string } | null;
    /** my claim's clock starts at my first download, or by itself at this time (ms); null: it is running */
    clockWaits?: number | null;
    /** what the automatic check found in my version that waits for review: a corrected one can still replace it */
    warned?: { score: number | null; reasons: string[] } | null;
    /** giving it up takes it back to the group, or to the people who repair; '' when it cannot be; the fee in RMB fen */
    giveUp?: '' | 'group' | 'repair'; giveUpFeeMinor?: number;
    /** an older site: abandoning apart from releasing, each with its fee (RMB fen) */
    canAbandon?: boolean; abandonFeeMinor?: number; releaseFeeMinor?: number;
    timeMs: number; day: string; dayLabel: string; dueMs: number; pkg: string; zip: string;
    late: boolean; claimDue: { halfPayAt: number; releaseAt: number | null } | null;
    /** the fix deadline (24 h after the rejection), for the shot's owner; none during a second check */
    fixDue?: number | null;
    /** free to take in a bulk claim */
    batch?: boolean;
    /** mine: I may download it (owner, claimer or admin); own: I uploaded it, so a fix may keep its files */
    sub: { name: string; at: string; by: string; sha: string; version: string; size: number; team: boolean; comparison: boolean; mine: boolean; own?: boolean } | null;
    review: { team: boolean; by: string; at: string; reasons: string; note: NotePart[]; marks: Mark[]; upheld: { at: string; note: NotePart[] } | null } | null;
    canAppeal: boolean; canFinalAbandon: boolean; compare: string; rejected: string;
    /** cancel the review of my own upload still waiting: 'ok', 'locked' (a reviewer has it open) or ''; withdrawId: that version */
    withdraw?: 'ok' | 'locked' | ''; withdrawId?: string;
    history: History | null;
};

/** Somebody is uploading this shot, or an upload just ended; detail: the server's own text, behind "Details" */
export type Strip = { kind: 'checking' | 'other' | 'done' | 'failed'; text: string; detail?: string; pct: number | null; paused?: boolean; lock?: string; refresh?: boolean };
