// The task picked in Tasks, on the right (split from TasksPage.tsx, review item 176)
import { useEffect, useRef, useState } from 'react';
import { call } from '../../shared/lib/bridge';
import { getJson } from '../../shared/lib/api';
import { fmtTime } from '../../shared/lib/format';
import { useStable } from '../../shared/lib/hooks';
import { useConnected, useLiveSoon, usePoll, useReconnect } from '../../shared/lib/live';
import { part, path } from '../../shared/lib/path';
import { t } from '../../shared/i18n/i18n';
import { w } from '../../shared/i18n/words';
import { cx, Ic } from '../../shared/ui/bits';
import { SeekContext, ShotHistory } from '../../shared/ui/review';
import { Loading } from '../../shared/ui/ScreenState';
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
 * The picked task's row, asked again when the group's shots change, when the list is loaded again (list: its rows) and every
 * minute as a fallback. What was read stays shown meanwhile, and when a later read fails
 */
export function useTaskRow(org: string, id: string, list: unknown) {
    const key = `${org}\n${id}`;
    const [got, setGot] = useState<{ key: string; r: RowData | null; failed: boolean }>({ key: '', r: null, failed: false });
    const turn = useRef(0);
    const load = useStable(async () => {
        const mine = (turn.current += 1);
        if (!id) return;
        try {
            const x = await getJson<RowData>(path`/${org}/work/tasks/${id}/row`, { cache: 'no-store' });
            if (mine !== turn.current) return;
            setGot((was) => ({ key, r: x.size || was.key !== key ? x : { ...x, size: was.r?.size || 0 }, failed: false }));
            // the size before downloading: the row's can be 0, the main process asks the site's download answer then
            if (x.size) return;
            const z = await call<{ size: number | null }>('work.size', id).catch(() => null);
            if (mine === turn.current && z?.size) setGot((y) => (y.r ? { ...y, r: { ...y.r, size: z.size as number } } : y));
        } catch {
            if (mine === turn.current) setGot((was) => ({ key, r: was.key === key ? was.r : null, failed: true }));
        }
    });
    // biome-ignore lint/correctness/useExhaustiveDependencies: another task (key), or the list loaded again, asks anew (triggers)
    useEffect(() => { void load(); return () => { turn.current += 1; }; }, [key, list]);
    const connected = useConnected();
    useLiveSoon('work', load);
    useReconnect(load);
    usePoll(load, id ? (connected ? 60_000 : 30_000) : null);
    return { r: got.key === key ? got.r : null, failed: got.key === key && got.failed, retry: () => void load() };
}

/**
 * The task picked, on the right: its state, the reviewer's note with the marked frames, pay, deadlines, where it belongs, its
 * file and last upload (RowFacts), the video, the history, ask about it. The main button only when its row is not in view.
 */
export function Detail({ org, id, v, list, onPreview, onClose }: { org: string; id: string; v: string; list: unknown; onPreview: (r: RowData, at?: number) => void; onClose: () => void }) {
    const words = w();
    const { r, failed, retry } = useTaskRow(org, id, list);
    const inView = useRowInView(id, Boolean(r));
    if (!id) return <aside className="dk-split-detail is-empty"><p className="dk-empty">{t('desk.tasks.pickTask')}</p></aside>;
    const base = path`/${org}/work/tasks/${id}`;
    const own = r?.claim === 'mine' && !r.trialOf;
    return (
        <aside className="dk-split-detail" aria-label={t('desk.tasks.taskDetail')}>
            <div className="dk-detail-head">
                <h2>{r ? `${r.code} · ${r.name}` : id}</h2>
                <button type="button" className="btn btn-quiet btn-icon" aria-label={words.close} onClick={onClose}><Ic name="x" /></button>
            </div>
            {failed && <p className="dk-empty" role="alert">{words.loadFailed} <button type="button" className="dk-link" onClick={retry}>{t('common.tryAgain')}</button></p>}
            {!r && !failed && <Loading />}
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
