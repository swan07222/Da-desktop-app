// The row of the task picked in Tasks (TaskDetail.tsx), kept fresh apart from the lists
import { useEffect, useRef, useState } from 'react';
import { call } from '../../shared/lib/bridge';
import { getJson } from '../../shared/lib/api';
import { useStable } from '../../shared/lib/hooks';
import { useConnected, useLiveSoon, usePoll, useReconnect } from '../../shared/lib/live';
import { path } from '../../shared/lib/path';
import type { RowData } from './rowTypes';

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
