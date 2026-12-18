import { useState } from 'react';
import { t } from '../../shared/i18n/i18n';
import { getJson, post } from '../../shared/lib/api';
import { usePoll } from '../../shared/lib/live';
import { errorText } from '../../shared/lib/errorText';

/** backend/src/modules/qc: one run of the customer's white-model QC on this shot's current version */
export type Qc = {
    state: 'unconfigured' | 'running' | 'done' | 'failed'; runId?: string; score: number | null;
    status: string; verdict: string; reasons: string[]; error: string; startedAt?: string; finishedAt?: string;
};
export type QcScore = ReturnType<typeof useQcScore>;

/**
 * The QC score of the package I uploaded (backend/src/modules/workbench/routes/qc.js). Asked only on a click: a version already
 * scored answers its score at once, else a run starts and is asked after every few seconds until it ends (not while the tab is
 * hidden). url: the shot's base, /<org>/work/tasks/<id>
 */
export function useQcScore(url: string) {
    const [qc, setQc] = useState<Qc | null>(null);
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const running = qc?.state === 'running';
    usePoll(async () => {
        const d = await getJson<{ qc: Qc | null }>(`${url}/qc`, { cache: 'no-store' });
        if (d.qc && d.qc.state !== 'running') setQc(d.qc);
    }, running ? 2500 : null);
    const run = async () => {
        setOpen(true);
        setError('');
        setBusy(true);
        try {
            const d = await post<{ ok: boolean; qc?: Qc; error?: string }>(`${url}/qc`);
            if (d.qc) setQc(d.qc);
        } catch (err) {
            setError(errorText(err));
        } finally {
            setBusy(false);
        }
    };
    return { qc, open, busy, error, running, run, close: () => setOpen(false) };
}

/** The button in the row's actions */
export function QcButton({ q, off }: { q: QcScore; off: boolean }) {
    return (
        <button type="button" className="btn wk-qc-btn" onClick={q.run} disabled={off || q.busy || q.running} aria-expanded={q.open}
            title={t('workbench.Row.qcScoreTitle')}>
            {q.running ? t('review.QueueRow.qcRunning') : q.qc?.state === 'done' && q.qc.score !== null
                ? t('workbench.Row.qcScoreIs', { score: q.qc.score }) : t('workbench.Row.qcScore')}
        </button>
    );
}

/** Under the row: the verdict, the score and the reasons the checker gave */
export function QcResult({ q }: { q: QcScore }) {
    const { qc, busy, error } = q;
    const done = qc?.state === 'done' ? qc : null;
    const tone = done?.status === 'passed' ? 'ok' : done?.status === 'failed' ? 'bad' : 'info';
    const verdict = !done ? '' : done.status === 'passed' ? t('review.QueueRow.qcPassed')
        : done.status === 'failed' ? t('review.QueueRow.qcNotPassed')
        : done.status === 'incomplete' ? t('review.QueueRow.qcIncomplete') : t('review.QueueRow.qcFinished');
    return (
        <div className="wk-qc" role="status">
            <div className="wk-qc-head">
                <b>{t('review.QueueRow.qcTitle')}</b>
                {done && <span className={`wk-status is-${tone}`}>{verdict}{done.score !== null && ` · ${t('review.QueueRow.qcScore', { score: done.score })}`}</span>}
                {qc?.state === 'running' && <span className="wk-status is-progress">{t('review.QueueRow.qcRunning')}</span>}
                <button type="button" className="wk-qc-close" onClick={q.close}>{t('review.QueueRow.qcClose')}</button>
            </div>
            {error && <p className="wk-qc-err">{error}</p>}
            {!error && !qc && busy && <p className="wk-qc-note">{t('review.QueueRow.qcStarting')}</p>}
            {qc?.state === 'running' && <p className="wk-qc-note">{t('review.QueueRow.qcRunningHint')}</p>}
            {qc?.state === 'unconfigured' && <p className="wk-qc-err">{t('review.QueueRow.qcUnconfigured')}</p>}
            {qc?.state === 'failed' && <p className="wk-qc-err">{t('review.QueueRow.qcFailed', { error: qc.error || '—' })}</p>}
            {done && (done.reasons.length > 0
                ? <ul className="wk-qc-reasons">{done.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
                : <p className="wk-qc-note">{t('review.QueueRow.qcNoReasons')}</p>)}
        </div>
    );
}
