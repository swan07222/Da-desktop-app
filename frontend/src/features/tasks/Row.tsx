import { memo, type ReactNode } from 'react';
import { useClock } from '../../shared/lib/hooks';
import { path } from '../../shared/lib/path';
import { t } from '../../shared/i18n/i18n';
import { fmtTime } from '../../shared/lib/format';
import { cx, Ic } from '../../shared/ui/bits';
import { Form, Submit } from '../../shared/ui/form';
import { confirm, Menu } from '../../shared/ui/overlay';
import type { PageObject } from '../../shared/lib/types';
import type { Compare } from './Overlay';
import { useHandUpload, UploadNote, type HandUpload, type Target } from './QuickUpload';
import { askAboutShot } from '../chat/ask';
import { QcButton, QcResult, useQcScore, type QcScore } from './QcScore';
import { NextStep as StudioNext, StudioButton, studioMissing } from '../studio/StudioButtons';
import { shotOfTask, useStudio } from '../studio/studio';
import { w } from '../../shared/i18n/words';
import { abandonText, dueOf, HOUR, isOverdue, memberOf, releaseFixText, releaseText } from './rowText';
import type { RowData, Strip } from './rowTypes';

/** The packing kit (the site's workbench/routes/index.js): signed-in workers and staff, whatever their group */
const KIT_URL = '/work/tasker-kit.zip';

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
 * ONE main button, and a ⋯ menu for the rest (B 32-40). The main button: my own shot's next step in Studio (NextStep), a free
 * shot's Take (claims only: nothing lands in the Downloads folder), someone else's shot Review (or Fix) in Studio. Without Studio
 * on this PC my own shot's main button is the plain download, and Fix in Studio stands beside it switched off. Everything the server still offers stays in ⋯: the plain and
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
    // no Studio on this PC: the plain download is the main button, NextStep is drawn switched off
    const noStudio = Boolean(studioMissing(studio));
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
            {own && noStudio && open && taskDl('btn btn-primary')}
            {own && <StudioNext r={r} />}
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
