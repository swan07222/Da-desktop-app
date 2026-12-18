import { useEffect, useRef, useState } from 'react';
import { call, on, type Transfer } from '../../shared/lib/bridge';
import { t } from '../../shared/i18n/i18n';
import { cx } from '../../shared/ui/bits';
import { confirm } from '../../shared/ui/overlay';
import { said, w } from '../../shared/i18n/words';
import { errorText } from '../../shared/lib/errorText';

/** The shot an upload is for: zip is the package name it should carry; state: 'todo' or a fix; code: the shot's code */
export type Target = { org: string; task: string; zip: string; state: string; code?: string };

/** text: plain words; detail: the server's own text (checks, file names, sha256), behind "Details" */
type Msg = { kind: 'bad' | 'ok' | 'warn'; text: string; detail?: string };

export type HandUpload = ReturnType<typeof useHandUpload>;

/**
 * Upload a ZIP by hand: the finished v2.1 ZIP picked from disk (the website's workbench QuickUpload, the app's way). The main
 * process picks the file and sends it in pieces (work.upload), and the progress comes back as transfer events. The normal way is
 * the row's one main button (desk/StudioButtons.tsx NextStep: Download to Studio → Fix → Upload); this one is in the row's ⋯ menu,
 * and its progress and answer show under the row (UploadNote).
 */
export function useHandUpload(target: Target, off: boolean) {
    const [busy, setBusy] = useState(false);
    const [pct, setPct] = useState(0);
    const [msg, setMsg] = useState<Msg | null>(null);
    const mine = useRef('');
    // biome-ignore lint/correctness/useExhaustiveDependencies: clears the message when the shot moves on (target.state is the trigger)
    useEffect(() => { if (!busy) setMsg(null); }, [target.state]);
    useEffect(() => on('transfer', (x: Transfer) => {
        if (x.id !== mine.current) return;
        if (x.state === 'running') { setPct(x.pct); if (x.resumed && x.received) setMsg({ kind: 'ok', text: t('workbench.QuickUpload.resuming', { done: String(x.received), total: String(x.total) }) }); return; }
        if (x.state === 'queued') return;
        if (x.state === 'retry') { setMsg({ kind: 'warn', text: t('workbench.QuickUpload.droppedWaiting', { s: x.text }) }); return; }
        mine.current = '';
        setBusy(false);
        if (x.state === 'stopped') { setMsg({ kind: 'warn', text: t('workbench.QuickUpload.cancelledResume') }); return; }
        if (x.state === 'failed' && !x.result) { setMsg({ kind: 'bad', text: [x.text || t('workbench.QuickUpload.theConnectionDroppedTryAgain'), said(x.hint)].filter(Boolean).join(' ') }); return; }
        const r = x.result;
        if (!r) return;
        setPct(100);
        const word = r.waiting ? t('workbench.QuickUpload.receivedChecking') : r.good ? t('workbench.QuickUpload.uploadPassedPlain') : t('workbench.QuickUpload.uploadRefusedPlain');
        setMsg({ kind: r.good ? 'ok' : 'bad', text: word, detail: r.waiting ? '' : r.text || '' });
    }), []);

    const start = async () => {
        if (busy || off) return;
        setMsg(null);
        setPct(0);
        try {
            type Up = { id?: string; cancelled?: boolean; unchecked?: boolean; token?: string; zh?: string; en?: string };
            let out = await call<Up>('work.upload', target.task);
            // a ZIP that did not pass Studio's check: said loudly, and only sent when the tasker says so (the token lasts 10 min)
            if (out?.unchecked && out.token) {
                if (!(await confirm(`${said(out) || ''}\n\n${w().notCheckedConfirm}`, { ok: w().uploadAnyway, danger: true }))) return;
                out = await call<Up>('work.upload', target.task, { confirm: out.token });
            }
            if (!out?.id) return;
            mine.current = out.id;
            setBusy(true);
        } catch (e) {
            setMsg({ kind: 'bad', text: errorText(e) });
        }
    };
    return { busy, pct, msg, start, off };
}

/** Under the row while a ZIP picked by hand goes up, and its answer; nothing otherwise */
export function UploadNote({ u, task }: { u: HandUpload; task: string }) {
    if (!u.busy && !u.msg) return null;
    return (
        <div className="wk-upload wk-quick" id={`upload-${task}`} tabIndex={-1}>
            <div className="og-progress" hidden={!u.busy}>
                <div className="og-progress-bar"><span style={{ width: `${u.pct}%` }} /></div>
                <span className="og-progress-text">{u.pct}%</span>
            </div>
            <p className={cx('og-upload-msg', u.msg && (u.msg.kind === 'bad' ? 'is-bad' : u.msg.kind === 'warn' ? 'is-warn' : 'is-ok'))} aria-live="polite">{u.msg?.text}</p>
            {u.msg?.detail && <details className="wk-tech"><summary>{t('workbench.QuickUpload.details')}</summary><p>{u.msg.detail}</p></details>}
        </div>
    );
}
