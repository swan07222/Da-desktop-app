// The files going up for a task (into: its id) or from a client (into: 'client:<project>'). The main process reads them from disk
// and sends them in pieces (work.sendFile), so they go on when another screen is opened; how far each is comes as 'transfer'
// events, and stays here until it is handed in, taken off the list, or the person signs out. Picked again after a stop or a
// restart, a file goes on from what the site has of it.
import { t } from '../../shared/i18n/i18n';
import { call, on, pathOf, type Transfer } from '../../shared/lib/bridge';
import { errorText, whyFailed } from '../../shared/lib/errorText';
import { createStore, useStore } from '../../shared/lib/store';
import { toast } from '../../shared/ui/overlay';

export type Sent = { into: string; key: string; transfer: string; name: string; size: number; pct: number; id: string; state: 'sending' | 'waiting' | 'done' | 'failed'; text: string };
const sent = createStore<Sent[]>([]);
/** Taken off the list while it was still on its way: its last events do not bring it back */
const gone = new Set<string>();
on('signed-out', () => { sent.set([]); gone.clear(); });

const isOf = (x: Transfer) => (s: Sent) => s.into === x.into && s.key === x.fileKey;
function take(x: Transfer) {
    if (!x.into || !x.fileKey || gone.has(x.id)) return;
    // stopped (in the transfer list, or here): off the list
    if (x.state === 'stopped') { sent.set(sent.get().filter((s) => s.transfer !== x.id)); return; }
    const now: Sent = {
        into: x.into, key: x.fileKey, transfer: x.id, name: x.name, size: x.total || sent.get().find(isOf(x))?.size || 0, pct: Math.floor(x.pct || 0), id: x.uploadId || '',
        state: x.state === 'done' ? 'done' : x.state === 'failed' ? 'failed' : x.state === 'retry' ? 'waiting' : 'sending',
        text: x.state === 'failed' ? whyFailed(x) || t('work.upload.failed') : x.state === 'retry' ? t('work.upload.waiting', { s: x.text }) : ''
    };
    const list = sent.get();
    sent.set(list.some(isOf(x)) ? list.map((s) => (isOf(x)(s) ? now : s)) : [...list, now]);
}
on('transfer', take);
// a window drawn again (a reload) finds what is still on its way, and what arrived
void call<Transfer[]>('transfer.list').then((all) => { if (Array.isArray(all)) all.forEach(take); }).catch(() => {});

export type Rules = { types?: string[]; maxMB?: number | null };
/** Why a file is not worth sending ('' when it is): said before it goes, not after an hour of uploading */
export function refuses(f: { name: string; size: number }, { types = [], maxMB }: Rules) {
    if (!f.size) return t('desk.work.empty', { name: f.name });
    if (types.length && !types.some((x) => f.name.toLowerCase().endsWith(`.${x.toLowerCase()}`))) return t('desk.work.wrongType', { name: f.name, types: types.join(', ') });
    return maxMB && f.size > maxMB * 1048576 ? t('desk.work.tooBig', { name: f.name, n: maxMB }) : '';
}

export async function addFiles(into: string, files: File[], rules: Rules = {}) {
    for (const f of files) {
        const why = refuses(f, rules);
        if (why) { toast.error(why); continue; }
        const path = pathOf(f);
        if (!path) { toast.error(t('desk.work.noFile')); continue; }
        try { await call('work.sendFile', into, path); } catch (e) { toast.error(errorText(e)); }
    }
}
/** A file that failed goes on from the pieces that arrived (the row stays, with a new transfer behind it) */
export const retryFile = (s: Sent) => void call('transfer.retry', s.transfer).catch((e) => toast.error(errorText(e)));
export function removeFile(s: Sent) {
    gone.add(s.transfer);
    sent.set(sent.get().filter((x) => x !== s));
    const active = s.state === 'sending' || s.state === 'waiting';
    void call(active ? 'transfer.cancel' : 'transfer.clear', s.transfer).catch(() => {});
}
/** Handed in: these uploads are the task's now */
export function clearFiles(into: string) {
    // (off the transfer list too: a window drawn again would offer them as files still to be handed in)
    for (const s of sent.get()) if (s.into === into) { gone.add(s.transfer); void call('transfer.clear', s.transfer).catch(() => {}); }
    sent.set(sent.get().filter((s) => s.into !== into));
}

export function useUploads(into: string) {
    const all = useStore(sent).filter((s) => s.into === into);
    return { sent: all, busy: all.some((s) => s.state === 'sending' || s.state === 'waiting'), failed: all.some((s) => s.state === 'failed'), ids: all.filter((s) => s.state === 'done').map((s) => s.id) };
}
