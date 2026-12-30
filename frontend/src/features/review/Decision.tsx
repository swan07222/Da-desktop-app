import { useId, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { w } from '../../shared/i18n/words';
import { t as tr } from '../../shared/i18n/i18n';
import { fmtTime } from '../../shared/lib/format';
import { cx, IconButton } from '../../shared/ui/bits';
import { MarkImage } from '../../shared/ui/overlay';
import { NoteText, ReviewMarks } from '../../shared/ui/review';
import { asksThird, canBeNoAttempt, clock, closedWhy, isDecided, MAX_MARKS, MAX_NOTE, missing } from './rules';
import type { Draft, DraftMark, Upload } from './types';

export type Failure = { text: string; /** the page is out of date: load it again */ again: boolean };

const Box = ({ title, children }: { title: string; children: ReactNode }) => <section className="rv-box"><h2>{title}</h2>{children}</section>;

/** What to know before deciding: the second check asked for, the client's wishes, the file check's notes, scores that disagree, an upload Studio did not check */
function Facts({ p }: { p: Upload }) {
    const t = w();
    const { appeal: a, checks, scores } = p;
    const unseen = checks.unverified.length > 0 && (
        <details>
            <summary>{t.rvUnverified(checks.unverified.length)}</summary>
            <ul>{checks.unverified.map((x, i) => <li key={i}>{x}</li>)}</ul>
        </details>
    );
    return (
        <>
            {a && (
                <Box title={[t.rvAppeal, fmtTime(a.at)].filter(Boolean).join(' · ')}>
                    <p className="rv-words"><NoteText note={a.reason} /></p>
                    <p className="dk-muted">{t.rvFirst}: {[p.review?.by, fmtTime(p.review?.at), a.firstReasons].filter(Boolean).join(' · ')}</p>
                    {a.firstNote.length > 0 && <p className="rv-words"><NoteText note={a.firstNote} /></p>}
                    <ReviewMarks marks={p.review?.marks ?? []} urlBase={p.marksUrl} label={t.rvMarks} />
                </Box>
            )}
            {p.clientNotes.length > 0 && <Box title={t.rvClientNotes}><ul>{p.clientNotes.map((x, i) => <li key={i}>{x}</li>)}</ul></Box>}
            {checks.warnings.length > 0 ? (
                <Box title={t.rvChecks}>
                    <p className="dk-muted">{t.rvChecksLead}</p>
                    <ul>{checks.warnings.map((x, i) => <li key={i}>{x}</li>)}</ul>
                    {unseen}
                </Box>
            ) : unseen && <section className="rv-box">{unseen}</section>}
            {(scores.differ || scores.unchecked) && (
                <Box title={scores.unchecked ? t.rvNoStudioCheck : t.rvScores}>
                    <dl className="dk-facts">
                        {/* (they differ only when the site's check has passed it: without a score it may not have looked at all) */}
                        {(scores.differ || scores.site !== null) && <><dt>{t.rvScoreSite}</dt><dd>{scores.site ?? t.outcomes.passed}</dd></>}
                        <dt>{t.rvScoreStudio}</dt><dd>{scores.unchecked ? <span className="dk-chip is-warn">{t.rvUnchecked}</span> : scores.studio ?? t.outcomes.problems}</dd>
                    </dl>
                </Box>
            )}
        </>
    );
}

/** The decision as it stands: who, when, why, and the frames marked with it. children: the way to change it */
function Decided({ p, children }: { p: Upload; children?: ReactNode }) {
    const t = w();
    const r = p.review!;
    return (
        <section className="rv-box">
            <p><span className={cx('dk-chip', r.status === 'approved' ? 'is-approved' : 'is-rejected')}>{t.reviewTabs[r.status] || r.status}</span> {[r.by, fmtTime(r.at)].filter(Boolean).join(' · ')}</p>
            {r.types && <p>{r.types}</p>}
            {r.parts.length > 0 && <p className="rv-words"><NoteText note={r.parts} /></p>}
            <ReviewMarks marks={r.marks} urlBase={p.marksUrl} label={t.rvMarks} />
            {children}
        </section>
    );
}

/** The frames marked for this return: each opens large, its time jumps the video, and it can be taken out. children: the ones marked before */
function Marks({ marks, onJump, onRemove, children }: { marks: DraftMark[]; onJump: (t: number) => void; onRemove: (m: DraftMark) => void; children?: ReactNode }) {
    const t = w();
    return (
        <section className="rv-marks">
            <h3>{t.rvMarks} <small>{marks.length}/{MAX_MARKS}</small></h3>
            {!marks.length && <p className="dk-muted">{t.rvMarksLead}</p>}
            <ul>
                {marks.map((m, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: two marks may be of the same moment; the list only grows at its end
                    <li key={`${m.t}-${i}`}>
                        <MarkImage src={m.image} alt={t.rvMarkAt(clock(m.t))}><img src={m.image} alt={t.rvMarkAt(clock(m.t))} /></MarkImage>
                        <span className="rm-cap"><button type="button" className="wk-tc" title={tr('ui.review.jumpToThisMoment')} onClick={() => onJump(m.t)}>{clock(m.t)}</button> {m.note}</span>
                        <IconButton label={t.rvMarkRemove(clock(m.t))} icon="trash" onClick={() => onRemove(m)} />
                    </li>
                ))}
            </ul>
            {children}
        </section>
    );
}

/**
 * The decision: why this person can only look, or the form, with the two buttons always in view under it. off: somebody else is
 * reviewing it, or this version is no longer the newest (said above the video)
 */
export function Decision({ p, draft, onChange, changing, onChanging, off, saving, failure, time, onJump, onRemoveMark, onDecide, onAgain }: {
    p: Upload; draft: Draft; onChange: (part: Partial<Draft>) => void; changing: boolean; onChanging: (on: boolean) => void;
    off: boolean; saving: boolean; failure: Failure | null; time: () => number;
    onJump: (t: number) => void; onRemoveMark: (m: DraftMark) => void; onDecide: (status: 'approved' | 'rejected') => void; onAgain: () => void;
}) {
    const t = w();
    const id = useId();
    const note = useRef<HTMLTextAreaElement>(null);
    const firstReason = useRef<HTMLInputElement>(null);
    // what a return missed when it was pressed: said next to each field until it is filled in
    const [asked, setAsked] = useState<ReturnType<typeof missing>>([]);
    const needs = asked.length ? missing(p, draft).filter((x) => asked.includes(x)) : asked;
    const closed = closedWhy(p, changing);
    const approved = p.review?.status === 'approved';
    const team = p.desk === 'team';
    const why = {
        '': '', decided: '', locked: t.rvLocked, viewOnly: t.rvViewOnly, own: team ? t.rvOwnTeam : t.rvOwn, overruled: t.rvOverruled, firstIsMe: t.rvFirstIsMe, clientRepair: t.rvClientRepair
    }[closed];

    const insertTime = () => {
        const el = note.current;
        if (!el) return;
        const before = el.value.slice(0, el.selectionStart);
        const head = `${before}${before && !/\s$/.test(before) ? ' ' : ''}${clock(time())} `;
        flushSync(() => onChange({ note: (head + el.value.slice(el.selectionEnd)).slice(0, MAX_NOTE) }));
        el.focus();
        el.setSelectionRange(head.length, head.length);
    };
    const giveBack = () => {
        const need = missing(p, draft);
        setAsked(need);
        if (need.length) {
            const field = (need[0] === 'reasons' ? firstReason : note).current;
            field?.focus();
            // (to the middle, so the words under it are in view too: focus alone leaves a visible field where it is)
            field?.scrollIntoView?.({ block: 'center' });
        }
        else onDecide('rejected');
    };
    // what pressing the buttons means here, in one line
    const means = approved ? (p.paid ? t.rvPaid : t.rvTakesBack) : p.appeal ? t.rvMeansSecond : team ? t.rvMeansTeam : t.rvMeansProject;

    return (
        <>
            <div className="rv-scroll">
                <Facts p={p} />
                {why && <p className="rv-box rv-why">{why}</p>}
                {isDecided(p) && !changing && (
                    <Decided p={p}>
                        {closed === 'decided' && p.canLock && <button type="button" className="btn" disabled={off} onClick={() => onChanging(true)}>{t.rvChange}</button>}
                    </Decided>
                )}
                {!closed && (
                    <div className="rv-form">
                        <h2>{t.rvDecision}</h2>
                        {p.reasons && (
                            <fieldset aria-describedby={needs.includes('reasons') ? `${id}-reasons` : undefined}>
                                <legend>{t.rvReasons}</legend>
                                <div className="rv-picks">
                                    {p.reasons.list.map((r, i) => (
                                        <label key={r.key}>
                                            <input type="checkbox" ref={i ? undefined : firstReason} checked={draft.reasons.includes(r.key)}
                                                onChange={(e) => onChange({ reasons: e.target.checked ? [...draft.reasons, r.key] : draft.reasons.filter((k) => k !== r.key) })} />
                                            {r.text}
                                        </label>
                                    ))}
                                </div>
                                {needs.includes('reasons') && <p className="rv-need" id={`${id}-reasons`}>{t.rvNeedReason}</p>}
                            </fieldset>
                        )}
                        <div>
                            <div className="rv-note-head">
                                <label htmlFor={`${id}-note`}>{p.appeal ? t.rvNoteSecond : t.rvNote}</label>
                                <button type="button" className="btn btn-quiet btn-small" onClick={insertTime}><span className="ic ic-clock" aria-hidden="true" />{t.rvInsertTime}</button>
                            </div>
                            <textarea ref={note} id={`${id}-note`} className="rv-input" rows={4} maxLength={MAX_NOTE} value={draft.note} placeholder={p.appeal ? undefined : t.rvNotePlace}
                                aria-invalid={needs.includes('note') || undefined} aria-describedby={needs.includes('note') ? `${id}-need` : undefined} onChange={(e) => onChange({ note: e.target.value })} />
                            {needs.includes('note') && <p className="rv-need" id={`${id}-need`}>{p.appeal ? t.rvNeedWhy : t.rvNeedNote}</p>}
                        </div>
                        {/* nothing to stop on without a video: the marks part shows only what was marked before */}
                        {(p.compare || p.source || draft.marks.length > 0 || (p.review?.marks?.length ?? 0) > 0) && <Marks marks={draft.marks} onJump={onJump} onRemove={onRemoveMark}>
                            {/* the site's rule: this version's earlier marks stay with the decision until new ones take their place */}
                            {changing && !draft.marks.length && <ReviewMarks marks={p.review?.marks ?? []} urlBase={p.marksUrl} label={t.rvMarksKept} />}
                        </Marks>}
                        {canBeNoAttempt(p) && (
                            <label className="rv-check">
                                <input type="checkbox" checked={draft.notAttempt} onChange={(e) => onChange({ notAttempt: e.target.checked })} />
                                <span><b>{t.rvNoAttempt}</b><small>{t.rvNoAttemptLead}</small></span>
                            </label>
                        )}
                        {asksThird(p) && <p className="rv-third">{t.rvThird}</p>}
                        {!team && !approved && p.returns > (p.review?.status === 'rejected' ? 1 : 0) && <p className="dk-muted">{t.rvReturned(p.returns)}</p>}
                    </div>
                )}
            </div>
            {!closed && (
                <div className="rv-foot">
                    {failure ? (
                        <p className="rv-failure" role="alert">{failure.text}{failure.again && <> <button type="button" className="dk-link" onClick={onAgain}>{t.rvLoadAgain}</button></>}</p>
                    ) : needs.length ? (
                        // said by the buttons, where it is seen whatever the form is scrolled to
                        <p className="rv-need" role="alert">{needs.map((k) => (k === 'reasons' ? t.rvNeedReason : p.appeal ? t.rvNeedWhy : t.rvNeedNote)).join(' ')}</p>
                    ) : <p className="dk-muted" role="status">{saving ? t.rvSaving : means}</p>}
                    <div className="rv-acts">
                        <button type="button" className="btn btn-danger" disabled={off || saving} onClick={giveBack}>{approved ? t.rvTakeBack : p.appeal ? t.rvKeep : t.rvReturn}</button>
                        {!approved && <button type="button" className="btn btn-primary" disabled={off || saving} onClick={() => onDecide('approved')}>{t.rvApprove}</button>}
                    </div>
                    {changing && <button type="button" className="btn btn-quiet btn-small" disabled={saving} onClick={() => onChanging(false)}>{t.rvNoChange}</button>}
                </div>
            )}
        </>
    );
}
