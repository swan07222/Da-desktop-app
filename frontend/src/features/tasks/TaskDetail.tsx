// The task picked in Tasks, on the right (split from TasksPage.tsx, review item 176)
import { useEffect, useState } from 'react';
import { call } from '../../shared/lib/bridge';
import { getJson } from '../../shared/lib/api';
import { fmtTime } from '../../shared/lib/format';
import { part, path } from '../../shared/lib/path';
import { t } from '../../shared/i18n/i18n';
import { w } from '../../shared/i18n/words';
import { cx, Ic } from '../../shared/ui/bits';
import { SeekContext, ShotHistory } from '../../shared/ui/review';
import { askAboutShot } from '../chat/ask';
import { NextStep, OnThisPc, StudioButton } from '../studio/StudioButtons';
import { RowFacts } from './RowFacts';
import type { RowData } from './rowTypes';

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

/**
 * The task picked, on the right: its state, the reviewer's note with the marked frames, pay, deadlines, where it belongs, its
 * file and last upload (RowFacts), the video, the history, ask about it. The main button only when its row is not in view.
 */
export function Detail({ org, id, v, onPreview, onClose }: { org: string; id: string; v: string; onPreview: (r: RowData, at?: number) => void; onClose: () => void }) {
    const words = w();
    const [r, setR] = useState<RowData | null>(null);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        setR(null);
        setFailed(false);
        if (!id) return undefined;
        let gone = false;
        void getJson<RowData>(path`/${org}/work/tasks/${id}/row`, { cache: 'no-store' })
            .then((x) => {
                if (gone) return;
                setR(x);
                // the size before downloading: the row's can be 0, the main process asks the site's download answer then
                if (!x.size) void call<{ size: number | null }>('work.size', id).then((z) => { if (!gone && z?.size) setR((y) => (y ? { ...y, size: z.size as number } : y)); }, () => {});
            }, () => { if (!gone) setFailed(true); });
        return () => { gone = true; };
    }, [org, id]);
    const inView = useRowInView(id, r);
    if (!id) return <aside className="dk-split-detail is-empty"><p className="dk-empty">{t('desk.tasks.pickTask')}</p></aside>;
    const base = path`/${org}/work/tasks/${id}`;
    const own = r?.claim === 'mine' && !r.trialOf;
    return (
        <aside className="dk-split-detail" aria-label={t('desk.tasks.taskDetail')}>
            <div className="dk-detail-head">
                <h2>{r ? `${r.code} · ${r.name}` : id}</h2>
                <button type="button" className="btn btn-quiet btn-icon" aria-label={words.close} onClick={onClose}><Ic name="x" /></button>
            </div>
            {failed && <p className="dk-empty">{words.loadFailed}</p>}
            {r && (
                <SeekContext.Provider value={(at) => onPreview(r, at)}>
                    <p className="dk-detail-meta">
                        <span className={cx('dk-chip', `is-${r.state}`)}>{words.states[r.state] || r.state}</span>
                        {r.dueMs > 0 && <span className={cx('dk-due', r.dueMs < Date.now() && (r.state === 'todo' || r.state === 'fix') && 'is-late')}>{t('desk.tasks.due')} {fmtTime(r.dueMs)}</span>}
                        <OnThisPc taskId={r.id} />
                    </p>
                    <div className="dk-actions">
                        {!inView && (own ? <NextStep r={r} /> : (r.sub || r.state === 'fix') && <StudioButton org={org} taskId={r.id} code={r.code} mode={r.sub && r.state !== 'fix' ? 'review' : 'fix'} primary />)}
                        <button type="button" className="btn" onClick={() => void askAboutShot(r.id)}><Ic name="chat" />{t('desk.tasks.askAbout')}</button>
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
