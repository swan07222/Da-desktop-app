import { memo, type ReactNode } from 'react';
import { useClock } from '../../shared/lib/hooks';
import { path } from '../../shared/lib/path';
import { t } from '../../shared/i18n/i18n';
import { fmtBytes, fmtClock, fmtCnyMinor, fmtDur, fmtTime } from '../../shared/lib/format';
import { cx, Ic } from '../../shared/ui/bits';
import { Form, Submit } from '../../shared/ui/form';
import { confirm, Menu } from '../../shared/ui/overlay';
import { NoteText, ReviewMarks, type History, type Mark, type NotePart } from '../../shared/ui/review';
import type { PageObject } from '../../shared/lib/types';
import type { Compare } from './Overlay';
import { useHandUpload, UploadNote, type HandUpload, type Target } from './QuickUpload';
import { KIT_URL } from './Kit';
import { askAboutShot } from '../chat/ask';
import { QcButton, QcResult, useQcScore, type QcScore } from './QcScore';
import { NextStep as StudioNext, StudioButton } from '../studio/StudioButtons';
import { shotOfTask, useStudio } from '../studio/studio';
import { w } from '../../shared/i18n/words';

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
    halfReasons?: { kind: 'late' | 'returned' | 'notAttempt'; at: number | null; n: number; by: string }[];
    /** a free shot: hours of full pay after taking it */
    fullPayHours?: number | null;
    /** my last upload was refused by the check and nothing newer was handed in */
    refused?: { at: string; text: string } | null;
    /** my claim's clock starts at my first download, or by itself at this time (ms); null: it is running */
    clockWaits?: number | null;
    /** inspection fees the owner pays on abandoning (RMB fen) */
    abandonFeeMinor?: number;
    timeMs: number; day: string; dayLabel: string; dueMs: number; pkg: string; zip: string;
    late: boolean; claimDue: { halfPayAt: number; releaseAt: number | null } | null;
    /** the fix deadline (24 h after the rejection), for the shot's owner; none during a second check */
    fixDue?: number | null;
    /** review fees I pay if I release this rejected shot of mine (RMB fen); 0 when none */
    releaseFeeMinor?: number;
    /** free to take in a bulk claim */
    batch?: boolean;
    /** mine: I may download it (owner, claimer or admin); own: I uploaded it, so a fix may keep its files */
    sub: { name: string; at: string; by: string; sha: string; version: string; size: number; team: boolean; comparison: boolean; mine: boolean; own?: boolean } | null;
    review: { team: boolean; by: string; at: string; reasons: string; note: NotePart[]; marks: Mark[]; upheld: { at: string; note: NotePart[] } | null } | null;
    canAppeal: boolean; canAbandon: boolean; canFinalAbandon: boolean; compare: string; rejected: string;
    /** cancel the review of my own upload still waiting: 'ok', 'locked' (a reviewer has it open) or ''; withdrawId: that version */
    withdraw?: 'ok' | 'locked' | ''; withdrawId?: string;
    history: History | null;
};
/** Somebody is uploading this shot, or an upload just ended; detail: the server's own text, behind "Details" */
export type Strip = { kind: 'checking' | 'other' | 'done' | 'failed'; text: string; detail?: string; pct: number | null; paused?: boolean; lock?: string; refresh?: boolean };

const HOUR = 3600e3;
/** My unsubmitted shot past its full-pay time: the server's clock (claimDue), the moment the pay drops, as in the countdown */
export const isOverdue = (r: RowData, now: number) => r.claim === 'mine' && r.state === 'todo' && !r.test && Boolean(r.claimDue) && now >= r.claimDue!.halfPayAt;
export const memberOf = (r: RowData) => r.claimName || t('workbench.Row.notTakenYet');
const targetOf = (org: string, r: RowData): Target => ({ org, task: r.id, zip: r.zip, state: r.state, code: r.code });

type RowProps = {
    r: RowData; org: string; tab: string; member: boolean; hidden: boolean;
    strip?: Strip; gone: boolean; note?: { kind: string; text: string }; chip?: string;
    /** the callbacks take the row's id, so the page passes the same functions to every row (Row is in memo) */
    onCompare: (c: Compare) => void;
    onDownload: (r: RowData, href: string, name: string, task: boolean) => void;
    onRefresh: () => void;
    /** shown on the right now; onPick: show it there (the code and name are its button, for the keyboard too) */
    picked?: boolean;
    onPick?: (id: string) => void;
};

const toTop = (p: PageObject | null) => { if (p?.props.errorMsg) window.scrollTo(0, 0); };
/** Asked before an upload is taken back from review; cancel: the other button's label, where ui/overlay's confirm takes one */
const askWithdraw = () => {
    const labels = { ok: t('workbench.Row.withdrawUpload'), cancel: t('workbench.Row.keepInReview') };
    return confirm(t('workbench.Row.cancelReviewConfirm'), labels);
};

/**
 * One shot, one line (2026-12-17 simplification, documents/desktop-app-review-2026-12-17.md B): the code and name, one state
 * word, the due time in words, ONE main button and a ⋯ menu for everything rare. Pay, paths, the version line, the deadline
 * block and the reviewer's note are in the task's panel on the right (RowFacts). Re-renders when its props change; the time only
 * re-renders the parts that show it (useClock).
 */
export const Row = memo(function Row(p: RowProps) {
    const { r, org, strip, gone } = p;
    const base = path`/${org}/work/tasks/${r.id}`;
    // a ZIP picked by hand (the ⋯ menu): only the owner's or a free shot, never one someone else holds
    const canUpload = r.state !== 'approved' && r.state !== 'final' && !r.trialOf && r.claim !== 'other';
    const hand = useHandUpload(targetOf(org, r), Boolean(strip?.lock) || gone);
    const open = r.state === 'todo' || r.state === 'fix';
    const late = useClock((now) => open && r.dueMs > 0 && r.dueMs < now);
    const overdue = useClock((now) => isOverdue(r, now));
    // QC score of the uploaded package: whoever may download it (the same rule as the 成果包 item), not a version sent back
    const qc = useQcScore(base);
    const canQc = Boolean(r.sub?.mine && r.state !== 'fix' && !r.trialOf && /\.zip$/i.test(r.sub.name));

    // the live strip goes away after a while; a refusal is said until something newer is handed in
    const refusedEl = r.refused && !gone ? (
        <div className="wk-live is-failed wk-refused">
            <span className="wk-live-text">{t(r.state === 'review' ? 'workbench.Row.replacementRefusedAt' : 'workbench.Row.uploadRefusedAt', { time: fmtTime(r.refused.at) })}</span>
            {r.refused.text && <details className="wk-tech"><summary>{t('workbench.QuickUpload.details')}</summary><p>{r.refused.text}</p></details>}
        </div>
    ) : null;
    const stripEl = !strip ? refusedEl : (
        <div className={cx('wk-live', strip.paused && 'is-paused', strip.kind === 'checking' && 'is-checking', strip.kind === 'done' && 'is-done', strip.kind === 'failed' && 'is-failed')} role="status">
            <span className="wk-live-text">{strip.text}{strip.refresh && ' '}</span>
            {strip.pct !== null && <span className="wk-live-bar"><span style={{ width: `${strip.pct}%` }} /></span>}
            {strip.refresh && <button type="button" className="wk-live-reload" onClick={p.onRefresh}>{t('common.refresh')}</button>}
            {strip.detail && <details className="wk-tech"><summary>{t('workbench.QuickUpload.details')}</summary><p>{strip.detail}</p></details>}
        </div>
    );
    // a returned shot says the reviewer's reasons in one line; the whole note is in the panel
    const why = r.state === 'fix' && r.review ? (r.review.reasons || r.review.marks[0]?.note || '') : '';
    return (
        <li id={`task-${r.id}`} data-task={r.id} data-state={r.state} data-claim={r.claim} hidden={p.hidden}
            className={cx('wk-row is-lean', `is-${r.state}`, r.test && 'is-test', late && 'is-late', `is-phase-${r.phase}`, overdue && 'is-overdue',
                gone && 'is-gone', Boolean(strip?.lock) && 'is-live-other', p.picked && 'is-picked')}>
            <div className="wk-body">
                <TitleLine p={p} />
                {why && <p className="wk-why" title={why}>{why}</p>}
            </div>
            <Actions p={p} base={base} hand={canUpload ? hand : null} qc={canQc ? qc : null} />
            {stripEl}
            <UploadNote u={hand} task={r.id} />
            {canQc && qc.open && <QcResult q={qc} />}
            {gone && (
                <p className="wk-upnote is-bad"><strong>{t('workbench.Row.thisTaskIsNoLonger')}</strong> {t('workbench.Row.theDispatcherRemovedItOr')} <button type="button" className="wk-live-reload" onClick={p.onRefresh}>{t('common.refresh')}</button></p>
            )}
        </li>
    );
});

/** The one state word of the six (desk/words.ts): the site's state, and for my own shot what Studio on this PC knows */
function useStateWord(r: RowData) {
    const { list } = useStudio();
    const words = w();
    if (r.state !== 'todo' && r.state !== 'fix') return { kind: r.state === 'review' ? 'info' : 'ok', text: words.states[r.state] || r.state };
    const shot = r.claim === 'mine' ? shotOfTask(list, r.id) : null;
    // a returned shot whose copy here is the old one (not the repair) is still "Returned"
    const here = shot && (r.state === 'todo' || shot.fix) ? shot : null;
    if (here?.zip && !here.handedIn) return { kind: 'ok', text: here.zip.verifying ? w().zipVerifying : words.stChecked };
    if (r.state === 'fix') return { kind: 'bad', text: words.states.fix };
    if (here || (r.claim === 'mine' && r.takenAt)) return { kind: 'taken', text: words.stInProgress };
    return { kind: 'idle', text: words.states.todo };
}

function TitleLine({ p }: { p: RowProps }) {
    const { r, gone } = p;
    const own = gone ? { kind: 'bad', text: t('workbench.Row.removedByTheDispatcher') } : p.note;
    const word = useStateWord(r);
    const taken = r.claimAt ? t('workbench.Row.taken', { time: fmtTime(r.claimAt) }) : undefined;
    const due = dueOf(r);
    return (
        <div className="wk-title-line">
            {r.sample ? <span className="test-tag is-sample" title={t('workbench.Samples.tagTitle')}>{t('workbench.Samples.tag')}</span>
                : r.test && <span className="test-tag" title={t('workbench.Row.testTaskForTryingThe')}>{t('common.test2')}</span>}
            {/* the task's name shows it on the right (the row's click does the same for the mouse) */}
            <button type="button" className="wk-pick-btn" aria-pressed={Boolean(p.picked)} onClick={() => p.onPick?.(r.id)}>
                <strong className="wk-name" title={`${r.project ? `${r.project} · ` : ''}${r.code} · ${r.file}`}>
                    {r.code && <span className="wk-code">{r.code}</span>}
                    <span className="wk-film"> {r.code && r.name.endsWith(` · ${r.code}`) ? r.name.slice(0, -r.code.length - 3) : r.name}</span>
                </strong>
            </button>
            {own ? <span className={`wk-status js-status is-${own.kind}`}>{own.text}</span>
                : <span className={cx('wk-status js-status', `is-${p.chip || word.kind}`)}
                    title={r.state === 'approved' && r.review ? t('workbench.Row.passedReviewBy', { name: r.review.by, time: fmtTime(r.review.at) }) : undefined}>{word.text}</span>}
            {r.trialOf && r.claim === 'none' && <span className="wk-owner is-other">{t('workbench.Row.trialCopyOf', { name: r.trialOf })}</span>}
            {r.state !== 'approved' && r.state !== 'final' && r.claim === 'other' && <span className="wk-owner is-other js-owner" title={taken}>{t('workbench.Row.responsible', { name: memberOf(r) })}</span>}
            {due > 0 && <DueIn at={due} />}
        </div>
    );
}

/**
 * The time that matters for this shot: my fix's deadline, the end of my full pay (a test shot: its release), else the shot's own
 * due date; 0 when nothing counts down (uploaded, approved, a fix waiting for a second check, a claim whose clock has not started)
 */
function dueOf(r: RowData): number {
    if (r.state !== 'todo' && r.state !== 'fix') return 0;
    if (r.claim === 'mine' && r.state === 'fix') return r.next?.kind === 'appeal' ? 0 : r.fixDue || r.dueMs;
    if (r.claim === 'mine' && r.claimDue && !r.clockWaits) return r.test ? r.claimDue.releaseAt || 0 : r.claimDue.halfPayAt;
    return r.dueMs;
}

/** "Due in 3 h", red under 2 h; "Overdue" once past. The exact time is in the tooltip and in the panel. */
function DueIn({ at }: { at: number }) {
    const words = w();
    const text = useClock((now) => {
        const ms = at - now;
        if (ms <= 0) return words.overdue;
        const min = Math.max(1, Math.ceil(ms / 60000));
        if (min < 60) return words.dueIn(words.durMin(min));
        const h = Math.floor(min / 60);
        return words.dueIn(h < 48 ? words.durH(h) : words.durD(Math.floor(h / 24)));
    });
    const soon = useClock((now) => at - now < 2 * HOUR);
    return <span className={cx('wk-due', soon && 'is-late')} title={t('workbench.Row.deadline', { time: fmtTime(at) })}>{text}</span>;
}

/**
 * The task's panel on the right (pages/org-work.tsx Detail): everything the row no longer carries. Pay with fees and why it is
 * halved, where the shot belongs, its file, the last upload's version line, the deadline block, what to do now and the reviewer's
 * note with the marked frames.
 */
export function RowFacts({ r, org }: { r: RowData; org: string }) {
    const words = w();
    const base = path`/${org}/work/tasks/${r.id}`;
    const where = [r.client, r.production, r.project, r.folder].filter(Boolean).join(' / ');
    const half = r.halfPay && r.payMinor !== null && !r.test ? halfWhy(r) : '';
    return (
        <div className="dk-facts-box">
            {r.state === 'fix' && <ReviewNote r={r} marksUrl={`${base}/marks`} />}
            <Deadline r={r} />
            <NextHint r={r} />
            <dl className="dk-facts">
                {!r.test && r.payMinor !== null && <><dt>{t('workbench.Row.pay')}</dt><dd><Pay r={r} pay={r.payMinor} /></dd></>}
                {where && <><dt>{words.where}</dt><dd>{where}</dd></>}
                <dt>{words.file}</dt>
                <dd>{r.file}{r.size > 0 ? ` · ${fmtBytes(r.size)}` : ''}{r.video && r.durationSec > 0 ? ` · ${fmtDur(r.durationSec)}` : ''}</dd>
                {r.sub && r.state !== 'todo' && (
                    <>
                        <dt>{t('common.upload')}</dt>
                        <dd title={`sha256 ${r.sub.sha}`}>
                            {r.sub.by ? t('workbench.Row.uploadedBy', { time: fmtTime(r.sub.at), name: r.sub.by }) : t('workbench.Row.uploaded', { time: fmtTime(r.sub.at) })}
                            {' · '}<span className="tt-ver">{r.sub.version}</span>{' · '}{fmtBytes(r.sub.size)}
                        </dd>
                    </>
                )}
            </dl>
            {half && <p className="wk-upnote wk-half-why">{half}</p>}
            {r.state !== 'fix' && <ReviewNote r={r} marksUrl={`${base}/marks`} />}
        </div>
    );
}

/** "Pay ¥3.99 − review fee ¥0.13 (3%) → ¥3.86": the amount the statement will show (fen from the server, so base − fee = pay exactly) */
export function Pay({ r, pay }: { r: Pick<RowData, 'fees' | 'halfPay' | 'halfReasons'>; pay: number }) {
    const f = r.fees;
    const why = halfWhy(r);
    const half = r.halfPay && <> · <span title={why || undefined}>{t('workbench.Row.halfPay')}</span></>;
    if (!f) return <span className="tt-pay">{t('workbench.Row.pay')} {fmtCnyMinor(pay)}{half}</span>;
    const base = fmtCnyMinor(f.base);
    return (
        <span className="tt-pay" title={t('workbench.Row.inspectionFeeTitle', { base })}>
            {t('workbench.Row.pay')} {base}{half}
            <span className="tt-pay-fee"> − {t('workbench.Row.reviewFeeRate', { count: f.count, fee: fmtCnyMinor(f.fee) })} → </span>{fmtCnyMinor(f.pay)}
        </span>
    );
}

/** "Half pay: full pay ended Dec 11 14:30; marked not a real attempt by Li": '' when nothing is known */
function halfWhy(r: Pick<RowData, 'halfReasons'>) {
    const parts = (r.halfReasons || []).map((x) => (x.kind === 'late' ? (x.at ? t('workbench.Row.halfWhyLateAt', { time: fmtTime(x.at) }) : t('workbench.Row.halfWhyLate'))
        : x.kind === 'returned' ? t('workbench.Row.halfWhyReturned', { n: x.n })
            : x.by ? t('workbench.Row.halfWhyNotAttemptBy', { name: x.by, time: x.at ? fmtTime(x.at) : '' }) : t('workbench.Row.halfWhyNotAttempt')));
    return parts.length ? t('workbench.Row.halfWhy', { why: parts.join('; ') }) : '';
}

/** 2.5 → "2.5"; whole hours without decimals */
const hoursText = (h: number) => String(Math.round(h * 10) / 10);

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

/**
 * One main deadline per shot, as a clock time (Beijing) with the time left: full pay until …, or once that passed the release;
 * the release second and smaller. Nothing counts down before the clock starts (assigned or bulk-taken and not downloaded).
 */
function Deadline({ r }: { r: RowData }) {
    const now = useClock();
    const d = r.claimDue;
    const at = (ms: number) => `${fmtTime(ms)} ${t('workbench.Row.beijingTime')}`;
    if (r.state === 'fix' && r.claim === 'mine') {
        // the same for a fix: 24 h after the rejection, stopped while a second reviewer checks it
        if (r.next?.kind === 'appeal') return <p className="wk-claim-deadline"><span className="wk-countdown"><Ic name="clock" />{t('workbench.Row.fixClockPaused')}</span></p>;
        if (!r.fixDue) return null;
        const left = r.fixDue - now;
        return (
            <p className={cx('wk-claim-deadline', left < 30 * 60000 && 'is-late')}>
                <span className={cx('wk-countdown', left < 30 * 60000 && 'is-late')}>
                    <Ic name="clock" />{left > 0 ? t('workbench.Row.fixDueAt', { time: at(r.fixDue), left: leftText(left) }) : t('workbench.Row.fixTimeIsUp')}
                </span>
            </p>
        );
    }
    // a free shot: how long full pay lasts once taken (the clock starts when it is taken)
    if (r.state === 'todo' && r.claim === 'none' && r.fullPayHours && !r.test) {
        return <p className="wk-claim-deadline"><span><Ic name="clock" />{t('workbench.Row.fullPayIfTaken', { h: hoursText(r.fullPayHours) })}</span></p>;
    }
    // assigned to me (or taken in a bulk claim) and not downloaded: no clock yet
    if (r.claim === 'mine' && r.clockWaits) {
        return (
            <p className="wk-claim-deadline">
                <span><Ic name="clock" />{t('workbench.Row.clockWaits', { time: at(r.clockWaits) })}</span>
            </p>
        );
    }
    if (!d) return null;
    const release = d.releaseAt !== null && d.releaseAt > now ? d.releaseAt : null;
    const soon = (ms: number) => ms - now < 30 * 60000;
    // test shots have no full pay to lose: the release is the deadline
    if (r.test) {
        return release ? (
            <p className={cx('wk-claim-deadline', soon(release) && 'is-late')}>
                <span className={cx('wk-countdown', soon(release) && 'is-late')}><Ic name="clock" />{t('workbench.Row.uploadBy', { time: at(release), left: leftText(release - now) })}</span>
            </p>
        ) : null;
    }
    const past = now >= d.halfPayAt;
    return (
        <p className={cx('wk-claim-deadline', past && 'is-late')}>
            {!past ? (
                <span className={cx('wk-countdown', soon(d.halfPayAt) && 'is-late')}>
                    <Ic name="clock" />{t('workbench.Row.fullPayUntil', { time: at(d.halfPayAt), left: leftText(d.halfPayAt - now) })}
                </span>
            ) : (
                <span className="wk-countdown is-late">
                    <Ic name="clock" />{release ? t('workbench.Row.fullPayEndedReleaseAt', { time: at(release), left: leftText(release - now) }) : t('workbench.Row.pastTheFullPayTime')}
                </span>
            )}
            {!past && release && <small className="wk-release-at">{t('workbench.Row.releasedAt', { time: at(release) })}</small>}
        </p>
    );
}

/** What to do now, in words (the panel; the row's button does it) */
function NextHint({ r }: { r: RowData }) {
    const now = useClock();
    const next = <span className="wk-next-lbl">{t('workbench.Row.next')}</span>;
    if ((r.state === 'todo' || r.state === 'fix') && r.claim !== 'other' && !r.trialOf) {
        return (
            <p className="wk-next">
                {next}
                {r.state === 'fix' && r.next?.kind === 'appeal' ? t('workbench.Row.waitingForASecondReviewer')
                    : r.state === 'fix' ? <>{r.next && <><b>{r.next.text}</b> · </>}{t('workbench.Row.fixWhatTheReviewerNoted')}</>
                        : r.claim === 'none' ? t('workbench.Row.downloadTakeItThenUpload')
                            : t('workbench.Row.whenItIsDoneUpload')}
            </p>
        );
    }
    if (r.state !== 'review' || !r.sub) return null;
    const h = Math.max(0, Math.floor((now - Date.parse(r.sub.at)) / HOUR));
    return (
        <p className="wk-next is-wait">
            {next}
            {r.sub.team ? <><b>{r.next ? r.next.text : t('workbench.Row.waitingForYourTeam')}</b> · {r.next?.movesAt && r.next.movesAt > now
                ? t('workbench.Row.movesToSiteReviewIn', { left: leftText(r.next.movesAt - now) }) : t('workbench.Row.thenTheSiteReviewsIt')}</>
                : <>{r.next && <><b>{r.next.text}</b> · </>}{h < 1 ? t('workbench.Row.uploadedJustNowWaitingFor') : h < 24 ? t('workbench.Row.waitingForTheReviewerFor', { n: h }) : t('workbench.Row.waitingForTheReviewerFor2', { n: Math.floor(h / 24) })}</>}
        </p>
    );
}

export function ReviewNote({ r, marksUrl }: { r: RowData; marksUrl: string }) {
    const v = r.review;
    if (!v) return null;
    const marks = <ReviewMarks marks={v.marks} urlBase={marksUrl} label={t('workbench.Row.markedFramesClickAnImage', { n: v.marks.length })} />;
    if (r.state === 'approved' || r.state === 'final') {
        if (!v.note.length && !v.marks.length) return null;
        return (
            <div className="wk-note is-ok wk-pass-note">
                <strong>{t('workbench.Row.reviewerNote')}</strong> · {v.by} · {fmtTime(v.at)}
                {v.note.length > 0 && <p><NoteText note={v.note} /></p>}
                {marks}
            </div>
        );
    }
    return (
        <div className="wk-note is-bad">
            <strong>{v.team ? t('workbench.Row.teamReviewerNote') : t('workbench.Row.reviewerNote')}</strong> · {fmtTime(v.at)}{v.reasons && ` · ${v.reasons}`}
            {v.marks[0] && <p className="wk-first-mark"><b>{t('workbench.Row.firstIssueAt', { time: fmtClock(v.marks[0].t) })}</b>{v.marks[0].note && ` · ${v.marks[0].note}`}</p>}
            <p>{v.note.length ? <NoteText note={v.note} /> : t('workbench.Row.noReasonGivenContactThe')}</p>
            {marks}
            {v.upheld && (
                <>
                    <p><strong>{t('workbench.Row.secondCheckRejectionKept')}</strong> · {fmtTime(v.upheld.at)}</p>
                    <p><NoteText note={v.upheld.note} /></p>
                </>
            )}
            {/* asking for a second check is in the row's ⋯ menu (Appeal) */}
        </div>
    );
}

/**
 * ONE main button, and a ⋯ menu for the rest (B 32-40). The main button: my own shot's next step in Studio (NextStep), a free
 * shot's Take (claims only: nothing lands in the Downloads folder), someone else's shot Review (or Fix) in Studio. Without Studio
 * on this PC my own shot's main button is the plain download. Everything the server still offers stays in ⋯: the plain and
 * starter downloads, my last upload, comparison and .sha256, QC score, a ZIP by hand, Release, Cancel review, Appeal, Abandon,
 * Final abandon, the packing kit, Ask about this shot.
 */
function Actions({ p, base, hand, qc }: { p: RowProps; base: string; hand: HandUpload | null; qc: QcScore | null }) {
    const { r, tab, gone, member } = p;
    const words = w();
    const { state: studio } = useStudio();
    const open = r.state === 'todo' || r.state === 'fix';
    const claim = `${base}/claim?tab=${tab}`;
    const own = r.claim === 'mine' && !r.trialOf;
    const free = r.state === 'todo' && r.claim === 'none' && !r.trialOf;
    const canRelease = open && r.claim === 'mine';
    // no Studio on this PC and none coming (not bundled, not being set up): NextStep draws nothing, the plain download stands in
    const noStudio = Boolean(studio && !studio.installed && !studio.installing && !studio.bundled);
    const dl = (href: string, name: string, cls: string, text: ReactNode, o: { task?: boolean; title?: string; role?: string } = {}) => (
        <a className={cx(cls, 'js-download')} href={gone ? undefined : href} download role={o.role} title={o.title} aria-disabled={gone || (o.task && !member) || undefined} data-task-download={o.task ? '1' : undefined}
            onClick={(e) => { e.preventDefault(); if (!gone) p.onDownload(r, href, name, Boolean(o.task)); }}>{text}</a>
    );
    const taskDl = (cls: string, role?: string) => dl(`${base}/download`, `${r.pkg}.zip`, cls,
        r.rejected ? t('workbench.Row.downloadRejectedUpload') : r.state === 'fix' ? t('workbench.Row.starterZip') : words.plainDownload,
        { task: true, role, title: !member ? t('workbench.Row.youAreNotSignedIn') : undefined });
    // someone else's shot (team leader, reviewer, admin): Review in Studio when there is an upload, else Fix; the other one in ⋯
    const fixable = !own && !r.trialOf && r.state !== 'final' && (Boolean(r.sub) || r.state === 'fix' || Boolean(r.rejected) || r.repair);
    const otherMain = fixable ? (r.sub && r.state !== 'fix' ? 'review' : 'fix') : '';
    return (
        <div className="wk-actions">
            {own && (noStudio ? (open && taskDl('btn btn-primary')) : <StudioNext r={r} />)}
            {free && (
                <Form action={claim} className="wk-claim wk-take-form" keep after={toTop}>
                    <input type="hidden" name="action" value="take" />
                    <Submit className="btn btn-primary" disabled={gone || !member} title={member ? words.takeTitle : t('workbench.Row.youAreNotSignedIn')}><Ic name="plus" />{words.take}</Submit>
                </Form>
            )}
            {otherMain && <StudioButton org={p.org} taskId={r.id} code={r.code} name={r.pkg} primary mode={otherMain} />}
            <Menu className="row-menu wk-more" summaryClass="btn wk-more-btn" label={words.moreActions} title={words.moreActions} summary="⋯">
                {(close) => (
                    <div className="row-menu-list" role="menu">
                        <button type="button" role="menuitem" onClick={() => { close(); void askAboutShot(r.id); }}><Ic name="chat" />{t('workbench.Row.askAboutThisShot')}</button>
                        {/* the other Studio way for someone else's shot: Fix when the main one is Review */}
                        {otherMain === 'review' && <StudioButton org={p.org} taskId={r.id} code={r.code} name={r.pkg} mode="fix" />}
                        {hand && (
                            <button type="button" role="menuitem" disabled={hand.busy || hand.off} title={free ? words.uploadByHandClaims : undefined}
                                onClick={() => { close(); void hand.start(); }}><Ic name="upload" />{r.state === 'review' ? words.replaceByHand : words.uploadByHand}</button>
                        )}
                        {own && open && !noStudio && taskDl('', 'menuitem')}
                        {open && r.claim === 'other' && r.rejected && dl(`${base}/repair-download`, r.rejected, '', t('workbench.Row.downloadRejectedUpload'), { role: 'menuitem', title: t('workbench.Row.downloadTheRejectedUploadTo') })}
                        {r.sub?.mine && dl(`${base}/result`, r.sub.name, '', r.state === 'fix' ? t('workbench.Row.myLastUpload') : t('workbench.Row.deliverable'), { role: 'menuitem' })}
                        {r.compare && (
                            <button type="button" role="menuitem" title={t('workbench.Row.playTheOriginalWithMy')}
                                onClick={() => { close(); p.onCompare({ base: `${base}/source`, top: `${base}/result/white?v=${r.compare}`, title: r.file }); }}>{t('workbench.Row.compare')}</button>
                        )}
                        {r.sub?.comparison && r.state !== 'fix' && (
                            <>
                                {dl(`${base}/comparison`, 'comparison.mp4', '', 'comparison.mp4', { role: 'menuitem' })}
                                {r.sub.mine && dl(`${base}/sha256`, `${r.sub.name}.sha256`, '', '.sha256', { role: 'menuitem' })}
                            </>
                        )}
                        {qc && <QcButton q={qc} off={gone} />}
                        {(own || free) && <a href={KIT_URL} download="ybtianke-packing-kit.zip" role="menuitem"><Ic name="download" />{words.packingKit}</a>}
                        {canRelease && (
                            // releasing my rejected shot charges this round's review fees (claim.js): say how much first
                            <Form action={claim} className="wk-claim wk-release" keep after={toTop} confirm={r.state === 'todo' ? releaseText(r) : releaseFixText(r)}>
                                <input type="hidden" name="action" value="release" />
                                <Submit role="menuitem" disabled={gone} title={t('workbench.Row.giveThisTaskBackSo')}>{t('workbench.Row.release')}</Submit>
                            </Form>
                        )}
                        {r.state === 'review' && r.withdraw && (
                            // back to in progress under the same claim: the clock is not extended (review/withdraw.js), said before it happens
                            <Form action={`${base}/withdraw?tab=${tab}`} className="wk-claim wk-withdraw" keep after={toTop} before={askWithdraw}>
                                <input type="hidden" name="submission" value={r.withdrawId || ''} />
                                <Submit role="menuitem" disabled={gone || r.withdraw === 'locked'}
                                    title={r.withdraw === 'locked' ? t('workbench.Row.cancelReviewLocked') : t('workbench.Row.cancelReviewTitle')}>{t('workbench.Row.cancelReview')}</Submit>
                            </Form>
                        )}
                        <Appeal r={r} org={p.org} tab={tab} />
                        {r.canAbandon && (
                            <Form action={claim} className="wk-abandon" keep danger after={toTop} confirm={abandonText(r)}>
                                <input type="hidden" name="action" value="abandon" />
                                <Submit role="menuitem" className="is-danger" disabled={gone}>{t('workbench.Row.abandon')}</Submit>
                            </Form>
                        )}
                        {r.canFinalAbandon && (
                            <details className="wk-final">
                                <summary className="is-danger" title={t('workbench.Row.cannotBeDoneMoveIt')}>{t('common.finalAbandon')}</summary>
                                {/* asked once more: Enter in the reason field would otherwise send the shot out at once */}
                                <Form action={claim} keep danger after={toTop} confirm={t('workbench.Row.finalAbandonConfirm')}>
                                    <input type="hidden" name="action" value="final-abandon" />
                                    {/* said above the box, where it is read in full: the client sees these words */}
                                    <label className="wk-final-reason">
                                        <span>{t('workbench.Row.reasonForFinalAbandon')}</span>
                                        <textarea name="reason" required maxLength={300} rows={3} aria-describedby={`final-client-${r.id}`} />
                                    </label>
                                    <small className="wk-final-note" id={`final-client-${r.id}`}>{t('workbench.Row.clientReadsReason')}</small>
                                    <Submit className="btn btn-danger">{t('workbench.Row.moveToFinalAbandonBox')}</Submit>
                                </Form>
                            </details>
                        )}
                    </div>
                )}
            </Menu>
        </div>
    );
}

/** Disagree with a rejection: ask another reviewer for a second check (the fix clock stops meanwhile) */
export function Appeal({ r, org, tab }: { r: RowData; org: string; tab: string }) {
    if (!r.canAppeal) return null;
    return (
        <details className="wk-appeal">
            <summary>{t('workbench.Row.disagreeAskAnotherReviewerTo')}</summary>
            <p className="wk-appeal-note">{t('workbench.Row.appealPausesClock')}</p>
            <Form action={path`/${org}/work/tasks/${r.id}/appeal?tab=${tab}`} keep after={toTop}>
                <textarea name="reason" rows={3} maxLength={500} required placeholder={t('workbench.Row.whyYouDisagreeEG')} aria-label={t('workbench.Row.whyYouDisagree')} />
                <Submit className="btn">{t('workbench.Row.askForASecondCheck')}</Submit>
                <small>{t('workbench.Row.oncePerVersionYouCan')}</small>
            </Form>
        </details>
    );
}
