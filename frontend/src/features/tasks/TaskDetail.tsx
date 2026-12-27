// The task picked in Tasks: on the right of the list, or under its row in a narrow window (split from TasksPage.tsx, review item 176)
import { useEffect, useState } from 'react';
import { part, path } from '../../shared/lib/path';
import { t } from '../../shared/i18n/i18n';
import { w } from '../../shared/i18n/words';
import { cx, Ic } from '../../shared/ui/bits';
import { SeekContext, ShotHistory } from '../../shared/ui/review';
import { Loading } from '../../shared/ui/ScreenState';
import { askAboutShot } from '../chat/ask';
import { useCanReview } from '../review/review';
import { NextStep, OnThisPc, StudioButton, useNextStep } from '../studio/StudioButtons';
import { useStateWord } from './Row';
import { RowFacts } from './RowFacts';
import { filmOf } from './rowText';
import type { RowData } from './rowTypes';
import { useTaskRow } from './useTaskRow';

/** The row of a task is on screen: its own main button is in view, so the panel does not draw a second one */
function useRowInView(id: string, loaded: unknown) {
    const [seen, setSeen] = useState(false);
    // biome-ignore lint/correctness/useExhaustiveDependencies: loaded is the trigger (the row may appear after its section loads)
    useEffect(() => {
        setSeen(false);
        const el = id ? document.getElementById(`task-${id}`) : null;
        if (!el) return undefined;
        const io = new IntersectionObserver(([e]) => setSeen(Boolean(e?.isIntersecting)));
        io.observe(el);
        return () => io.disconnect();
    }, [id, loaded]);
    return seen;
}

/** The same state word as in the task's row */
function StateWord({ r }: { r: RowData }) {
    const word = useStateWord(r);
    return <span className={cx('wk-status', `is-${word.kind}`)}>{word.text}</span>;
}

/** The row's main button, while the row itself is not on screen (Row.tsx Actions: the same rules) */
function MainButton({ r, org, again }: { r: RowData; org: string; again: () => void }) {
    const next = useNextStep(r, again);
    const reviewer = useCanReview();
    if (r.trialOf) return null;
    if (r.claim === 'mine' || (r.claim === 'none' && (r.state === 'todo' || r.state === 'fix'))) return next.missing && r.state !== 'review' ? null : <NextStep r={r} next={next} />;
    return r.state === 'review' && (reviewer || r.sub?.mine) ? <StudioButton org={org} taskId={r.id} code={r.code} mode="review" primary /> : null;
}

/**
 * The task picked: its state, the reviewer's note with the marked frames, pay, deadlines, where it belongs, its file and last
 * upload (RowFacts), the video, the history, ask about it. The main button only when its row is not in view.
 */
export function Detail({ org, id, v, list, onPreview, onClose }: { org: string; id: string; v: string; list: unknown; onPreview: (r: RowData, at?: number) => void; onClose: () => void }) {
    const words = w();
    const { r, failed, retry } = useTaskRow(org, id, list);
    const inView = useRowInView(id, Boolean(r));
    if (!id) return <aside className="dk-split-detail is-empty"><p className="dk-empty">{t('desk.tasks.pickTask')}</p></aside>;
    const base = path`/${org}/work/tasks/${id}`;
    return (
        <aside className="dk-split-detail" aria-label={t('desk.tasks.taskDetail')}>
            <div className="dk-detail-head">
                <h2>{r ? [r.code, filmOf(r)].filter(Boolean).join(' · ') : id}</h2>
                <button type="button" className="btn btn-quiet btn-icon" aria-label={words.close} onClick={onClose}><Ic name="x" /></button>
            </div>
            {failed && <p className="dk-empty" role="alert">{words.loadFailed} <button type="button" className="dk-link" onClick={retry}>{t('common.tryAgain')}</button></p>}
            {!r && !failed && <Loading />}
            {r && (
                <SeekContext.Provider value={(at) => onPreview(r, at)}>
                    <p className="dk-detail-meta">
                        <StateWord r={r} />
                        <OnThisPc taskId={r.id} />
                    </p>
                    <div className="dk-actions">
                        {!inView && <MainButton r={r} org={org} again={retry} />}
                        <button type="button" className="btn" onClick={() => void askAboutShot(r.id)}><Ic name="chat" />{t('workbench.Row.askAboutThisShot')}</button>
                    </div>
                    <RowFacts r={r} org={org} />
                    {r.video && (
                        // biome-ignore lint/a11y/useMediaCaption: a shot's source clip has no words
                        <video className="dk-detail-video" controls preload="metadata" src={`${base}/preview?v=${part(v)}`} />
                    )}
                    {r.history && <ShotHistory h={r.history} />}
                </SeekContext.Provider>
            )}
        </aside>
    );
}
