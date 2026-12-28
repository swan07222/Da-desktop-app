import { go } from '../../app/router';
import { t } from '../../shared/i18n/i18n';
import { call, on } from '../../shared/lib/bridge';
import { errorText } from '../../shared/lib/errorText';
import { createStore, useStore } from '../../shared/lib/store';
import { toast } from '../../shared/ui/overlay';
import { addTransfer } from '../../shared/ui/Transfers';
import { briefPath } from './parts';

/** Briefs whose sample is being picked or on its way (also after leaving the page and coming back) */
const sending = createStore<string[]>([]);
export const useSending = (id: string) => useStore(sending, (x) => x.includes(id));
on('signed-out', () => sending.set([]));

type Answer = { ok?: boolean; message?: string; cancelled?: boolean };
/**
 * The team's sample: the main process asks for the file and sends it from disk, and it shows in the transfer dock with how far
 * it is and a stop. True once the site has taken it
 */
export async function sendSample(id: string, note: string, maxMB: number) {
    if (sending.get().includes(id)) return false;
    sending.set([...sending.get(), id]);
    const key = `brief-${id}`;
    let row: ReturnType<typeof addTransfer> | undefined;
    let stopped = false;
    const offs = [
        on('brief-sample', (x) => { if (x.id === id) row = addTransfer('up', x.name || '', () => { stopped = true; void call('site.cancel', key).catch(() => {}); }); }),
        on('upload', (x) => {
            if (x.id !== key || !x.total) return;
            // all sent: the site checks and stores it before it answers
            if (x.loaded >= x.total) row?.progress(null, t('page.brief.sampleChecking'));
            else { const pct = Math.floor(x.loaded / x.total * 100); row?.progress(pct, t('page.brief.sampleSending', { pct }), { received: x.loaded, total: x.total }); }
        })
    ];
    const failed = (why: string) => { row?.finish(false, why); toast.error(why); return false; };
    try {
        const r = await call<Answer>('briefs.sample', id, note, maxMB);
        if (r?.cancelled) return false;
        if (!r?.ok) return failed(r?.message || t('page.brief.sampleFailed'));
        row?.finish(true, t('page.brief.sampleUploaded'));
        toast(t('page.brief.sampleUploaded'));
        if (location.pathname === briefPath(id)) void go(briefPath(id), { keep: true });
        return true;
    } catch (e) {
        if (stopped) { row?.finish(false, t('page.brief.sampleCancelled')); return false; }
        return failed(errorText(e) || t('page.brief.sampleFailed'));
    } finally {
        for (const off of offs) off();
        sending.set(sending.get().filter((x) => x !== id));
    }
}
