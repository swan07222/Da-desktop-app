// The two actions of the Tasks page for many tasks at once: download all my to-do tasks into Studio, upload all that are finished there
import { useRef, useState } from 'react';
import { call } from '../../shared/lib/bridge';
import { fmtBytes } from '../../shared/lib/format';
import { useMounted } from '../../shared/lib/hooks';
import { useAllMoving } from '../../shared/lib/moving';
import { t } from '../../shared/i18n/i18n';
import { w } from '../../shared/i18n/words';
import { confirm, toast } from '../../shared/ui/overlay';
import { canSend, sendFromStudio } from '../studio/handIn';
import { showError } from '../studio/StudioButtons';
import { shotOfTask, useStudio } from '../studio/studio';
import { leftOut, type Left } from './rowText';
import type { RowData } from './rowTypes';

/** Download all into Studio: at most this many at a time */
const FETCH_MAX = 50;

/** Download all my to-do tasks into Studio (the main process takes them two at a time). n: how many there are to download */
export function useFetchAll(todo: RowData[]) {
    const { list: inStudio } = useStudio();
    const mineToFetch = todo.filter((r) => r.claim === 'mine' && !r.trialOf && !shotOfTask(inStudio, r.id));
    const [fetching, setFetching] = useState(false);
    const fetchAll = async () => {
        const some = mineToFetch.slice(0, FETCH_MAX);
        // asked first: a downloaded task's clock runs, and it can be a lot of data
        const size = some.every((r) => r.size > 0) ? some.reduce((n, r) => n + r.size, 0) : 0;
        const clocks = some.filter((r) => r.clockWaits).length;
        const ask = [t('desk.tasks.fetchAllAsk', { n: some.length }), size && t('desk.tasks.fetchAllSize', { size: fmtBytes(size) }), clocks && t('desk.tasks.fetchAllClock', { n: clocks })];
        if (!(await confirm(ask.filter(Boolean).join(' '), { ok: w().toStudio }))) return;
        setFetching(true);
        try {
            const out = await call<{ failed?: Left[] } | null>('work.toStudioAll', some.map((r) => ({ taskId: r.id, name: `${(r.pkg || r.id).replace(/\.zip$/i, '')}.zip`, code: r.code })));
            // more than one round: say how many of them went, so the rest is not thought to be on its way
            const failed = out?.failed ?? [];
            const n = some.length - failed.length;
            if (n) toast(some.length < mineToFetch.length ? t('desk.tasks.fetchAllSome', { n, total: mineToFetch.length, max: FETCH_MAX }) : t('desk.tasks.fetchAllStarted', { n }));
            if (failed.length) toast.error(t('desk.tasks.fetchAllSkipped', { n: failed.length, why: leftOut(failed) }));
        } catch (e) { showError(e); } finally { setFetching(false); }
    };
    return { n: mineToFetch.length, fetching, fetchAll };
}

/**
 * Upload all finished: my tasks whose ZIP passed the check in Studio and the site does not have (never a returned task's old copy).
 * n: how many there are; sending: how far it got, while it runs
 */
export function useSendAll(todo: RowData[], fix: RowData[]) {
    const { list: inStudio } = useStudio();
    // tasks whose upload runs now (from any screen): not offered again until it ends
    const moving = useAllMoving();
    const ready = [...new Map([...todo, ...fix].map((r) => [r.id, r])).values()]
        .map((r) => ({ r, shot: r.claim === 'mine' && !r.trialOf ? shotOfTask(inStudio, r.id) : null }))
        .filter((x) => canSend(x.shot, x.r) && !moving[x.r.id]?.up);
    // one after another (the main process queues each upload), with how far it got and a Stop; leaving the page does not stop
    // it (the person asked for these uploads), it only stops drawing the progress
    const mounted = useMounted();
    const [sending, setSending] = useState<{ at: number; n: number } | null>(null);
    const stopSending = useRef(false);
    const sendAll = async () => {
        const list = ready;
        stopSending.current = false;
        setSending({ at: 0, n: list.length });
        let n = 0;
        for (const [i, { r, shot }] of list.entries()) {
            if (stopSending.current) break;
            if (mounted()) setSending({ at: i + 1, n: list.length });
            try {
                if (await sendFromStudio(r.id, shot!.package)) n += 1;
            } catch (e) { showError(e); }
        }
        if (stopSending.current) toast(t('desk.tasks.sendingStopped', { done: n, n: list.length }));
        else if (n) toast(t('desk.tasks.uploadAllStarted', { n }));
        if (mounted()) setSending(null);
    };
    return { n: ready.length, sending, sendAll, stop: () => { stopSending.current = true; } };
}
