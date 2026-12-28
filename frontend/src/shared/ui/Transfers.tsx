import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n/i18n';
import { createStore, useStore } from '../lib/store';
import { cx, IconButton } from './bits';
import './transfers.css';

/**
 * The uploads and downloads of this PC, on every page. queued: waiting for its turn (nothing moves yet); open: a finished file's "Show in
 * folder"; retry: a failed one's "Retry" (run() answers true once a new transfer is on its way: this row then goes); gone: the row was
 * dismissed (the main process forgets that transfer too)
 */
type Transfer = {
    id: number; kind: 'up' | 'down'; name: string; pct: number | null; text: string; state: 'queued' | 'running' | 'done' | 'failed';
    /** bytes moved and the whole size (0: not known yet), for "12.3 / 48 MB" */
    received?: number; total?: number;
    pause?: { label: string; run: () => void };
    cancel?: () => void; open?: { label: string; run: () => void }; retry?: { label: string; run: () => Promise<boolean> }; gone?: () => void;
};

const store = createStore<Transfer[]>([]);
export const resetTransfers = () => store.set([]);
/** What the dock lists now */
export const dockItems = () => store.get();
let nextId = 0;
const patch = (id: number, p: Partial<Transfer>) => store.set(store.get().map((item) => (item.id === id ? { ...item, ...p } : item)));
const drop = (id: number) => store.set(store.get().filter((item) => item.id !== id));
const dismiss = (item: Transfer) => { drop(item.id); item.gone?.(); };

const isActive = (item: Transfer) => item.state === 'running' || item.state === 'queued';

export function addTransfer(kind: 'up' | 'down', name: string, cancel?: () => void, { queued = false, gone }: { queued?: boolean; gone?: () => void } = {}) {
    const id = (nextId += 1);
    store.set([{ id, kind, name, pct: 0, text: kind === 'up' ? t('ui.Transfers.startingUpload') : t('ui.Transfers.waitingForTheServer'), state: queued ? 'queued' : 'running', cancel, gone }, ...store.get()]);
    let finished = false;
    return {
        controls(name: string, pause?: Transfer['pause']) {
            if (!finished) patch(id, { name, pause });
        },
        /** pct null: no end known (the server is checking) */
        progress(pct: number | null, text?: string, { queued = false, received, total }: { queued?: boolean; received?: number; total?: number } = {}) {
            if (!finished) patch(id, { pct: pct === null ? null : Math.max(0, Math.min(100, pct)), state: queued ? 'queued' : 'running', ...(text ? { text } : {}), ...(total ? { received, total } : {}) });
        },
        /** open: a finished file's "Show in folder"; retry: a failed one's "Retry". A finished row stays until it is dismissed (or "Clear finished") */
        finish(ok: boolean, text: string, open?: Transfer['open'], retry?: Transfer['retry']) {
            // told again: an upload the site took can still be refused by its check (a row dismissed meanwhile stays away)
            finished = true;
            patch(id, { state: ok ? 'done' : 'failed', text, open: ok ? open : undefined, retry: ok ? undefined : retry, ...(ok ? { pct: 100 } : {}) });
        }
    };
}

const done = (item: Transfer) => item.state === 'done' || item.state === 'failed';
/** 12.3 MB, 480 KB: the size in the unit that reads best */
function size(bytes: number) {
    if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(1)} GB`;
    if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(bytes >= 104857600 ? 0 : 1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
/** "12.3 / 48 MB" while it moves (the unit of the whole size for both); '' until the size is known */
function moved(item: Transfer) {
    if (!item.total || item.received === undefined || item.state === 'queued' || item.state === 'failed') return '';
    if (item.state === 'done') return size(item.total);
    const whole = size(item.total);
    const unit = whole.split(' ')[1];
    const part = size(item.received);
    return `${part.endsWith(unit) ? part.slice(0, -unit.length - 1) : part} / ${whole}`;
}

/** The dock's title line: what still moves; then how many finished and, apart from them, how many failed */
export function dockSummary(items: { state: Transfer['state'] }[]) {
    const count = (...states: Transfer['state'][]) => items.filter((item) => states.includes(item.state)).length;
    const active = count('running', 'queued');
    if (active) return t('ui.Transfers.active', { active });
    const itemsCount = count('done');
    const failed = count('failed');
    return [itemsCount && t('ui.Transfers.finished', { itemsCount }), failed && t('ui.Transfers.failed', { failed })].filter(Boolean).join(' · ');
}

export function TransferDock() {
    const items = useStore(store);
    const [closed, setClosed] = useState(false);
    // rows whose "Retry" is on its way (pressed once; a second press waits for the answer)
    const [trying, setTrying] = useState<number[]>([]);
    const retry = (item: Transfer) => {
        if (!item.retry || trying.includes(item.id)) return;
        setTrying((ids) => [...ids, item.id]);
        void item.retry.run().then((ok) => {
            setTrying((ids) => ids.filter((x) => x !== item.id));
            if (ok) drop(item.id);
        });
    };
    const newest = items[0]?.id ?? 0;
    const active = items.filter(isActive).length;
    const failures = items.filter((item) => item.state === 'failed').length;
    const failed = failures > 0;
    const finishedCount = items.filter(done).length;
    // (one that failed is said here only: it opens for that too)
    const had = useRef(failures);
    useEffect(() => { if (newest) setClosed(false); }, [newest]);
    useEffect(() => { if (failures > had.current) setClosed(false); had.current = failures; }, [failures]);
    // Everything finished well: shrink to a small pill after 4 s so the panel stops covering the page (a failure stays open)
    useEffect(() => {
        if (!items.length || active || failed) return undefined;
        const id = setTimeout(() => setClosed(true), 4000);
        return () => clearTimeout(id);
    }, [items.length, active, failed]);
    if (!items.length) return null;
    return (
        <aside className={cx('wk-dock', closed && 'is-collapsed')} id="wkDock" aria-label={t('ui.Transfers.transfers')}>
            <button type="button" className="wk-dock-head" aria-expanded={!closed} onClick={() => setClosed(!closed)}>
                <span className="wk-dock-title">{t('ui.Transfers.transfers')}</span>
                <span className="wk-dock-sum" role="status" aria-live="polite">{dockSummary(items)}</span>
                <span className="ic ic-chevron wk-dock-caret" aria-hidden="true" />
            </button>
            <ul className="wk-dock-list">
                {items.map((item) => (
                    <li key={item.id} className={cx('wk-tr', `is-${item.kind}`, `is-${item.state}`, item.state === 'running' && item.pct === null && 'is-indeterminate')}>
                        <span className="wk-tr-ico">{item.kind === 'up' ? '↑' : '↓'}</span>
                        <div className="wk-tr-main">
                            <span className="wk-tr-name">{item.name}</span>
                            <div className="wk-tr-bar" role="progressbar" aria-label={item.name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={item.pct === null ? undefined : Math.round(item.pct)} aria-valuetext={item.pct === null ? item.text : `${Math.round(item.pct)}%`}><span style={{ width: `${item.pct ?? 0}%` }} /></div>
                            <span className="wk-tr-text" role={item.state === 'failed' ? 'alert' : undefined}>{[moved(item), item.text].filter(Boolean).join(' · ')}</span>
                        </div>
                        {isActive(item) && item.pause && <button type="button" className="btn btn-small" onClick={item.pause.run}>{item.pause.label}</button>}
                        {item.state === 'done' && item.open && <button type="button" className="btn btn-small" onClick={item.open.run}>{item.open.label}</button>}
                        {item.state === 'failed' && item.retry && <button type="button" className="btn btn-small" disabled={trying.includes(item.id)} onClick={() => retry(item)}>{item.retry.label}</button>}
                        {isActive(item) && item.cancel
                            ? <button type="button" className="btn btn-small" onClick={item.cancel}>{t('common.cancel')}</button>
                            : <IconButton label={t('ui.Transfers.dismiss')} onClick={() => dismiss(item)} />}
                    </li>
                ))}
            </ul>
            {finishedCount > 1 && !closed && <button type="button" className="wk-dock-clear" onClick={() => items.filter(done).forEach(dismiss)}>{t('ui.Transfers.clearFinished')}</button>}
        </aside>
    );
}
