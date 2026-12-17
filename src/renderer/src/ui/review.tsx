import { createContext, useContext } from 'react';
import { t } from '../core/i18n';
import { fmtMinute } from '../core/format';
import { MarkImage } from './overlay';

/** Times in review notes jump the video there: the page gives the function that does it. */
export const SeekContext = createContext<((seconds: number) => void) | null>(null);

export type NotePart = { text: string; sec?: number };
export type Mark = { id: string; t: number; note: string };
/** What backend/src/app/pages/_review.js makes of the history of a shot. */
type Revision = {
    number: number; current: boolean; uploadedAt: string; originalApprovalAt: string; fixedBy: string;
    /** the tasker cancelled this version's review (when), or '' */
    withdrawnAt?: string;
    /** this version's file was removed after the keep period (shots/submission-retention.js), or '': the record stays */
    fileDeletedAt?: string;
    /** the same, marked when old versions were cleared (backups/old-versions.js): either one means the file is gone */
    fileRemovedAt?: string;
    teamPassed: { by: string; at: string } | null;
    teamPending: boolean;
    review: { status: string; team: boolean; at: string; reasons: string; note: NotePart[]; marks: Mark[]; appeal: { status: string; at: string; reason: NotePart[]; note: NotePart[] } | null } | null;
};
export type History = { assignedAt: string; marksUrl: string; revisions: Revision[] };

function Timecode({ t: at, children }: { t: number; children: string }) {
    const seek = useContext(SeekContext);
    return <button type="button" className="wk-tc" title={t('ui.review.jumpToThisMoment')} onClick={() => seek?.(at)}>{children}</button>;
}
export function NoteText({ note }: { note: NotePart[] }) {
    return <>{note.map((p, i) => (p.sec === undefined ? <span key={i}>{p.text}</span> : <Timecode key={i} t={p.sec}>{p.text}</Timecode>))}</>;
}

export function ReviewMarks({ marks, urlBase, label, canSeek = true }: { marks: Mark[]; urlBase: string; label: string; canSeek?: boolean }) {
    if (!marks.length) return null;
    return (
        <div className="rm-wrap">
            <p className="rm-title">{label}</p>
            <ul className="rm-list">
                {marks.map((m) => {
                    const at = `${(m.t || 0).toFixed(2)} s`;
                    return (
                        <li key={m.id}>
                            <MarkImage src={`${urlBase}/${m.id}`} alt={at}><img src={`${urlBase}/${m.id}`} alt={at} loading="lazy" /></MarkImage>
                            <span className="rm-cap">{canSeek ? <Timecode t={m.t || 0}>{at}</Timecode> : at}{m.note && ` ${m.note}`}</span>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}

export function ShotHistory({ h }: { h: History }) {
    const n = h.revisions.length;
    return (
        <details className="workflow-history">
            <summary>{t('ui.review.shotTimeline')}{n > 0 && ` · ${t('ui.review.nRevisions', { n })}`}</summary>
            <ol>
                {h.assignedAt && <li><strong>{t('ui.review.takenOrAssigned')}</strong> <small>{fmtMinute(h.assignedAt)}</small></li>}
                {h.revisions.map((r) => <RevisionItem key={r.number} r={r} marksUrl={h.marksUrl} />)}
            </ol>
        </details>
    );
}

function RevisionItem({ r, marksUrl }: { r: Revision; marksUrl: string }) {
    const v = r.review;
    const a = v?.appeal;
    return (
        <li>
            <strong>{t('ui.review.revision', { number: r.number })}</strong>
            {r.current && <> <span className="workflow-current">{t('ui.review.current')}</span></>}
            {' '}<small>{t('ui.review.uploaded')} {fmtMinute(r.uploadedAt)}</small>
            {(r.fileDeletedAt || r.fileRemovedAt) && <> <small className="workflow-removed" title={fmtMinute(r.fileDeletedAt || r.fileRemovedAt || '')}>{t('ui.review.fileRemoved')}</small></>}
            {r.originalApprovalAt && <div><b>{t('ui.review.originalVersionApproved')}</b> <small>{fmtMinute(r.originalApprovalAt)}</small></div>}
            {r.fixedBy && <div>{t('common.fixedBy')}{r.fixedBy}</div>}
            {r.teamPassed && <div><b>{t('ui.review.passedInTeam')}</b> <small>{r.teamPassed.by} · {fmtMinute(r.teamPassed.at)}</small></div>}
            {v ? (
                <>
                    <div><b>{v.status === 'approved' ? t('common.approved2') : v.team ? t('ui.review.teamRequestedChanges') : t('ui.review.changesRequested')}</b> <small>{fmtMinute(v.at)}</small>{v.reasons && ` · ${v.reasons}`}</div>
                    {v.note.length > 0 && <p><NoteText note={v.note} /></p>}
                    <ReviewMarks marks={v.marks} urlBase={marksUrl} label={t('ui.review.viewMarkedFrames')} canSeek={r.current} />
                    {a && (
                        <>
                            <div><b>{a.status === 'overturned' ? t('ui.review.secondCheckApproved') : a.status === 'upheld' ? t('ui.review.secondCheckRejectionKept') : t('ui.review.secondCheckRequested')}</b> <small>{fmtMinute(a.at)}</small></div>
                            <p><NoteText note={a.reason} /></p>
                            {a.note.length > 0 && <p><NoteText note={a.note} /></p>}
                        </>
                    )}
                </>
            ) : r.withdrawnAt ? <div><b>{t('ui.review.reviewCancelled')}</b> <small>{fmtMinute(r.withdrawnAt)}</small></div>
                : <div>{!r.current ? t('ui.review.superseded') : r.teamPending ? t('ui.review.awaitingTeamReview') : t('ui.review.awaitingReview')}</div>}
        </li>
    );
}
