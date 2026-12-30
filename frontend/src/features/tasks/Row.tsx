import { memo } from 'react';
import { useClock } from '../../shared/lib/hooks';
import { path } from '../../shared/lib/path';
import { t } from '../../shared/i18n/i18n';
import { fmtDue, fmtTime } from '../../shared/lib/format';
import { cx, Ic } from '../../shared/ui/bits';
import type { Compare } from './Overlay';
import { useHandUpload, UploadNote, type HandUpload, type Target } from './QuickUpload';
import { QcResult, useQcScore, type QcScore } from './QcScore';
import { NextStep, useNextStep, useStudioCopy } from '../studio/StudioButtons';
import { shotOfTask, useStudio } from '../studio/studio';
import { useCanReview } from '../review/review';
import { w } from '../../shared/i18n/words';
import { dueOf, filmOf, HOUR, isOverdue, memberOf } from './rowText';
import { RowMenu, sendRow } from './RowMenu';
import type { RowData, Strip } from './rowTypes';

const targetOf = (org: string, r: RowData): Target => ({ org, task: r.id, zip: r.zip, state: r.state, code: r.code });

export type RowProps = {
    r: RowData; org: string; tab: string; member: boolean; hidden: boolean;
    strip?: Strip; gone: boolean; note?: { kind: string; text: string }; chip?: string;
    /** the callbacks take the row's id, so the page passes the same functions to every row (Row is in memo) */
    onCompare: (c: Compare) => void;
    onDownload: (r: RowData, href: string, name: string, task: boolean) => void;
    onRefresh: () => void;
    /** only this row is read again */
    onReread: (r: RowData) => void;
    /** shown on the right now; onPick: show it there (the code and name are its button, for the keyboard too) */
    picked?: boolean;
    onPick?: (id: string) => void;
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

    // the live strip goes away after a while; a refusal, and what the automatic check found in a version that waits, are said until
    // something newer is handed in
    const refusedEl = r.warned && !gone ? <CheckWarning r={r} /> : r.refused && !gone ? (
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

/**
 * The automatic check found problems in my version that waits for review: a corrected one can replace it now. (Not by cancelling the
 * review: the new upload's time would then be the hand-in time for the pay. That stays in the ⋯ menu)
 */
function CheckWarning({ r }: { r: RowData }) {
    const v = r.warned!;
    return (
        <div className="wk-live is-failed wk-refused" role="status">
            <span className="wk-live-text">{v.score !== null && <b>{t('workbench.Row.checkFoundScore', { score: v.score })} · </b>}{t('workbench.Row.checkFound')}</span>
            {v.reasons.length > 0 && <details className="wk-tech"><summary>{t('workbench.Row.checkReasons')}</summary><ul>{v.reasons.map((x) => <li key={x}>{x}</li>)}</ul></details>}
        </div>
    );
}

/** The one state word of the six (shared/i18n/words.ts): the site's state, and for my own shot what Studio on this PC knows */
export function useStateWord(r: Pick<RowData, 'id' | 'state' | 'claim' | 'takenAt'>) {
    const { list } = useStudio();
    const words = w();
    if (r.state !== 'todo' && r.state !== 'fix') return { kind: r.state === 'review' ? 'info' : 'ok', text: words.states[r.state] || r.state };
    const shot = r.claim === 'mine' ? shotOfTask(list, r.id) : null;
    // a returned shot whose copy here is the old one (not the repair) is still "Returned"
    const here = shot && (r.state === 'todo' || shot.fix) ? shot : null;
    if (here?.zip && !here.handedIn && !here.refused) return { kind: 'info', text: here.zip.verifying ? w().zipVerifying : words.stChecked };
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
                    <span className="wk-film"> {filmOf(r)}</span>
                </strong>
            </button>
            {own ? <span className={`wk-status js-status is-${own.kind}`}>{own.text}</span>
                : <span className={cx('wk-status js-status', `is-${p.chip || word.kind}`)}
                    title={(r.state === 'approved' || r.state === 'final') && r.review ? t('workbench.Row.passedReviewBy', { name: r.review.by, time: fmtTime(r.review.at) }) : undefined}>{word.text}</span>}
            {r.trialOf && r.claim === 'none' && <span className="wk-owner is-other">{t('workbench.Row.trialCopyOf', { name: r.trialOf })}</span>}
            {r.state !== 'approved' && r.state !== 'final' && r.claim === 'other' && <span className="wk-owner is-other js-owner" title={taken}>{t('workbench.Row.responsible', { name: memberOf(r) })}</span>}
            {due > 0 && <DueIn at={due} r={r} />}
        </div>
    );
}

/**
 * "Due in 3 h", red under 2 h; "Overdue" once past. My shot past its full-pay time is not overdue: it can still be uploaded, and
 * says what it pays now. The exact time is in the tooltip and in the panel.
 */
function DueIn({ at, r }: { at: number; r: RowData }) {
    const words = w();
    const half = useClock((now) => isOverdue(r, now));
    const text = useClock((now) => {
        if (isOverdue(r, now)) return words.halfPayNow;
        const ms = at - now;
        if (ms <= 0) return words.overdue;
        const min = Math.max(1, Math.ceil(ms / 60000));
        if (min < 60) return words.dueIn(words.durMin(min));
        const h = Math.floor(min / 60);
        return words.dueIn(h < 48 ? words.durH(h) : words.durD(Math.floor(h / 24)));
    });
    const soon = useClock((now) => at - now < 2 * HOUR);
    const title = half ? t('workbench.Row.halfWhy', { why: t('workbench.Row.halfWhyLateAt', { time: fmtTime(r.claimDue!.halfPayAt) }) }) : t('workbench.Row.deadline', { time: fmtDue(at) });
    return <span className={cx('wk-due', (half || soon) && 'is-late')} title={title}>{text}</span>;
}

/**
 * ONE main button, and a ⋯ menu for the rest (RowMenu.tsx). The main button: my own shot's next step in Studio, or a free one's Take
 * (NextStep: it is taken by its download into Studio), someone else's upload Review, for who may open it. Without Studio on this PC: the
 * plain download, and the finished ZIP picked by hand.
 */
function Actions({ p, base, hand, qc }: { p: RowProps; base: string; hand: HandUpload | null; qc: QcScore | null }) {
    const { r, tab, gone, member } = p;
    const words = w();
    const reviewer = useCanReview();
    const next = useNextStep(r, p.onRefresh);
    const at = { org: p.org, taskId: r.id, code: r.code };
    const look = useStudioCopy({ ...at, mode: 'review' });
    const fix = useStudioCopy({ ...at, mode: 'fix' });
    const open = r.state === 'todo' || r.state === 'fix';
    const own = r.claim === 'mine' && !r.trialOf;
    const free = open && r.claim === 'none' && !r.trialOf;
    const noStudio = Boolean(next.missing);
    // someone else's upload: only for who may open it (admins: sub.mine; the review desks; whoever may fix a shot somebody gave up: rejected)
    const seen = !own && !free && !r.trialOf && Boolean(r.sub || r.rejected) && (reviewer || Boolean(r.sub?.mine) || Boolean(r.rejected));
    const main = seen && r.state === 'review';
    const signIn = member ? undefined : t('workbench.Row.youAreNotSignedIn');
    return (
        <div className="wk-actions">
            {free && noStudio && (
                <button type="button" className="btn btn-primary dk-next" disabled={gone || !member} title={signIn || words.takeTitle} onClick={() => void sendRow(`${base}/claim?tab=${tab}`, { action: 'take' })}>
                    <Ic name="plus" />{words.take}
                </button>
            )}
            {own && open && noStudio && (
                <>
                    {hand && <button type="button" className="btn dk-next" disabled={hand.busy || hand.off || Boolean(next.busy)} onClick={() => void hand.start()}><Ic name="upload" />{words.uploadByHand}</button>}
                    <button type="button" className="btn btn-primary dk-next" disabled={gone || !member} title={signIn || next.missing} onClick={() => p.onDownload(r, `${base}/download`, `${r.pkg}.zip`, true)}>
                        <Ic name="download" />{r.rejected ? t('workbench.Row.downloadRejectedUpload') : r.state === 'fix' ? t('workbench.Row.starterZip') : words.plainDownload}
                    </button>
                </>
            )}
            {(own || free) && !(noStudio && open) && !gone && <NextStep r={r} next={next} />}
            {main && (
                <button type="button" className="btn btn-primary dk-next" disabled={Boolean(look.busy || fix.busy || look.missing)} aria-busy={Boolean(look.busy || fix.busy) || undefined}
                    title={look.missing || words.reviewInStudio} onClick={() => void look.go()}><Ic name="eye" />{look.busy || fix.busy || words.review}</button>
            )}
            {!main && (look.busy || fix.busy) && <span className="dk-step" role="status">{look.busy || fix.busy}</span>}
            <RowMenu p={p} base={base} next={next} hand={own && open && noStudio ? null : hand} qc={qc} own={own} free={free}
                look={seen && !main && !look.missing ? () => void look.go() : null}
                fix={main && reviewer && r.sub?.team && !fix.missing ? () => void fix.go() : null} />
        </div>
    );
}
