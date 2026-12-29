import { t } from '../../shared/i18n/i18n';
import { w } from '../../shared/i18n/words';
import { fmtBytes, fmtClock, fmtCnyMinor, fmtDue, fmtDur, fmtTime } from '../../shared/lib/format';
import { useClock, useFeePct } from '../../shared/lib/hooks';
import { path } from '../../shared/lib/path';
import { cx, Ic } from '../../shared/ui/bits';
import { NoteText, ReviewMarks } from '../../shared/ui/review';
import { halfWhy, HOUR, isLate, leftText } from './rowText';
import type { RowData } from './rowTypes';

/**
 * The task's panel (TaskDetail.tsx): everything the row no longer carries. Pay with fees and why it is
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
                {/* the shot's own due date; what I have to keep (full pay, the fix) is the line above */}
                {r.dueMs > 0 && <><dt>{t('desk.tasks.due')}</dt><dd className={cx((r.state === 'todo' || r.state === 'fix') && r.dueMs < Date.now() && 'is-late')}>{fmtDue(r.dueMs)}</dd></>}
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

/** "¥3.99 − review fee ¥0.13 (3%) → ¥3.86": the amount the statement will show (fen from the server, so base − fee = pay exactly) */
export function Pay({ r, pay }: { r: Pick<RowData, 'fees' | 'halfPay' | 'halfReasons'>; pay: number }) {
    const f = r.fees;
    const why = halfWhy(r);
    const pct = useFeePct();
    const half = r.halfPay && <> · <span title={why || undefined}>{t('workbench.Row.halfPay')}</span></>;
    if (!f) return <span className="tt-pay">{fmtCnyMinor(pay)}{half}</span>;
    const base = fmtCnyMinor(f.base);
    return (
        <span className="tt-pay" title={t('workbench.Row.inspectionFeeTitle', { base, pct })}>
            {base}{half}
            <span className="tt-pay-fee"> − {t('workbench.Row.reviewFeeRate', { count: f.count, fee: fmtCnyMinor(f.fee), pct })} → </span>{fmtCnyMinor(f.pay)}
        </span>
    );
}

/** 2.5 → "2.5"; whole hours without decimals */
const hoursText = (h: number) => String(Math.round(h * 10) / 10);

/**
 * One main deadline per shot, as a clock time (Beijing's, said where the PC's own clock shows another) with the time left: full pay until …, or once that passed the release;
 * the release second and smaller. Nothing counts down before the clock starts (assigned or bulk-taken and not downloaded).
 */
function Deadline({ r }: { r: RowData }) {
    const now = useClock();
    const d = r.claimDue;
    if (r.state === 'fix' && r.claim === 'mine') {
        // the same for a fix: 24 h after the rejection, stopped while a second reviewer checks it
        if (r.next?.kind === 'appeal') return <p className="wk-claim-deadline"><span className="wk-countdown"><Ic name="clock" />{t('workbench.Row.fixClockPaused')}</span></p>;
        if (!r.fixDue) return null;
        const left = r.fixDue - now;
        return (
            <p className={cx('wk-claim-deadline', left < 30 * 60000 && 'is-late')}>
                <span className={cx('wk-countdown', left < 30 * 60000 && 'is-late')}>
                    <Ic name="clock" />{left > 0 ? t('workbench.Row.fixDueAt', { time: fmtDue(r.fixDue), left: leftText(left) }) : t('workbench.Row.fixTimeIsUp')}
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
                <span><Ic name="clock" />{t('workbench.Row.clockWaits', { time: fmtDue(r.clockWaits) })}</span>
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
                <span className={cx('wk-countdown', soon(release) && 'is-late')}><Ic name="clock" />{t('workbench.Row.uploadBy', { time: fmtDue(release), left: leftText(release - now) })}</span>
            </p>
        ) : null;
    }
    const past = isLate(r, now);
    return (
        <p className={cx('wk-claim-deadline', past && 'is-late')}>
            {!past ? (
                <span className={cx('wk-countdown', soon(d.halfPayAt) && 'is-late')}>
                    <Ic name="clock" />{t('workbench.Row.fullPayUntil', { time: fmtDue(d.halfPayAt), left: leftText(d.halfPayAt - now) })}
                </span>
            ) : (
                <span className="wk-countdown is-late">
                    <Ic name="clock" />{release ? t('workbench.Row.fullPayEndedReleaseAt', { time: fmtDue(release), left: leftText(release - now) }) : t('workbench.Row.pastTheFullPayTime')}
                </span>
            )}
            {!past && release && <small className="wk-release-at">{t('workbench.Row.releasedAt', { time: fmtDue(release) })}</small>}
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

function ReviewNote({ r, marksUrl }: { r: RowData; marksUrl: string }) {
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
