import { useEffect, useState } from 'react';
import { t } from '../core/i18n';
import { createStore, useStore } from '../core/store';
import { cx } from './bits';
import './transfers.css';

/** Uploads and downloads of this tab. The panel stays while people move between pages. */
/**
 * queued: waiting for its turn (nothing moves yet); open: a finished file's "Show in folder"; retry: a failed one's "Retry"
 * (run() answers true once a new transfer is on its way: this row then goes)
 */
type Transfer = {
    id: number; kind: 'up' | 'down'; name: string; pct: number | null; text: string; state: 'queued' | 'running' | 'done' | 'failed';
    cancel?: () => void; open?: { label: string; run: () => void }; retry?: { label: string; run: () => Promise<boolean> };
};

const store = createStore<Transfer[]>([]);
let nextId = 0;
const patch = (id: number, p: Partial<Transfer>) => store.set(store.get().map((item) => (item.id === id ? { ...item, ...p } : item)));
const drop = (id: number) => store.set(store.get().filter((item) => item.id !== id));

/** Something moves now (a transfer only waiting for its turn does not count: the lists keep updating meanwhile) */
export const transfersBusy = () => store.get().some((item) => item.state === 'running');
const isActive = (item: Transfer) => item.state === 'running' || item.state === 'queued';

export function addTransfer(kind: 'up' | 'down', name: string, cancel?: () => void, { queued = false } = {}) {
    const id = (nextId += 1);
    store.set([{ id, kind, name, pct: 0, text: kind === 'up' ? t('ui.Transfers.startingUpload') : t('ui.Transfers.waitingForTheServer'), state: queued ? 'queued' : 'running', cancel }, ...store.get()]);
    let finished = false;
    return {
        /** pct null: no end known (the server is checking) */
        progress(pct: number | null, text?: string, { queued = false } = {}) {
            if (!finished) patch(id, { pct: pct === null ? null : Math.max(0, Math.min(100, pct)), state: queued ? 'queued' : 'running', ...(text ? { text } : {}) });
        },
        /** open: a finished file's "Show in folder" (the row then stays a minute, so there is time to press it); retry: a failed one's "Retry" */
        finish(ok: boolean, text: string, open?: Transfer['open'], retry?: Transfer['retry']) {
            if (finished) return;
            finished = true;
            patch(id, { state: ok ? 'done' : 'failed', text, ...(ok ? { pct: 100, open } : { retry }) });
            if (ok) setTimeout(() => drop(id), open ? 60000 : 12000);
        }
    };
}

// closing or reloading the tab would stop an upload; moving between pages does not
window.addEventListener('beforeunload', (e) => { if (transfersBusy()) { e.preventDefault(); e.returnValue = ''; } });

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
    const failed = items.some((item) => item.state === 'failed');
    useEffect(() => { if (newest) setClosed(false); }, [newest]);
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
                <span className="wk-dock-sum">{active ? t('ui.Transfers.active', { active }) : t('ui.Transfers.finished', { itemsCount: items.length })}</span>
                <span className="ic ic-chevron wk-dock-caret" aria-hidden="true" />
            </button>
            <ul className="wk-dock-list">
                {items.map((item) => (
                    <li key={item.id} className={cx('wk-tr', `is-${item.kind}`, `is-${item.state}`, item.state === 'running' && item.pct === null && 'is-indeterminate')}>
                        <span className="wk-tr-ico">{item.kind === 'up' ? '↑' : '↓'}</span>
                        <div className="wk-tr-main">
                            <span className="wk-tr-name">{item.name}</span>
                            <div className="wk-tr-bar"><span style={{ width: `${item.pct ?? 0}%` }} /></div>
                            <span className="wk-tr-text">{item.text}</span>
                        </div>
                        {item.state === 'done' && item.open && <button type="button" className="btn btn-small" onClick={item.open.run}>{item.open.label}</button>}
                        {item.state === 'failed' && item.retry && <button type="button" className="btn btn-small" disabled={trying.includes(item.id)} onClick={() => retry(item)}>{item.retry.label}</button>}
                        {isActive(item) && item.cancel
                            ? <button type="button" className="btn btn-small" onClick={item.cancel}>{t('common.cancel')}</button>
                            : <button type="button" className="btn btn-small btn-icon" aria-label={t('ui.Transfers.dismiss')} onClick={() => drop(item.id)}>✕</button>}
                    </li>
                ))}
            </ul>
        </aside>
    );
}
