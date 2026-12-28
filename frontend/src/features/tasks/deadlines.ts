// What runs against me in each of my work groups (GET /<group>/work/api/v1/deadlines): my fixes, and the nearest end of full pay
// and release. The rail asks (features/shell/Shell), so a deadline is seen on every screen; the Tasks page shows its group's.
import { useEffect } from 'react';
import { getJson } from '../../shared/lib/api';
import { on } from '../../shared/lib/bridge';
import { useLiveSoon, usePoll, useReconnect } from '../../shared/lib/live';
import { createStore, useStore } from '../../shared/lib/store';

/** Times in ms; null: nothing of the kind runs */
export type Mine = { open: number; max: number; fixes: number; fixAt: number | null; halfPayAt: number | null; releaseAt: number | null };
type Clocks = Record<string, Mine | null>;
const clocks = createStore<Clocks>({});
export const useClocks = () => useStore(clocks);
let signIn = 0;
on('signed-out', () => { signIn += 1; clocks.set({}); });

export const SOON_MS = 30 * 60_000;
export type Reminder = { org: string; kind: 'halfPayAt' | 'releaseAt' | 'fixAt'; at: number };
/** The nearest deadline within the next half hour, in any group */
export function nextReminder(groups: Clocks, now: number): Reminder | null {
    let next: Reminder | null = null;
    for (const [org, mine] of Object.entries(groups)) {
        for (const kind of ['releaseAt', 'fixAt', 'halfPayAt'] as const) {
            const at = mine?.[kind];
            if (at && at > now && at <= now + SOON_MS && (!next || at < next.at)) next = { org, kind, at };
        }
    }
    return next;
}

/** Keeps the clocks of these groups current: asked when shots changed, when the connection is back, and every 5 minutes */
export function useDeadlineWatch(orgs: string[]) {
    const key = JSON.stringify(orgs);
    const load = async () => {
        const mine = signIn;
        for (const org of JSON.parse(key) as string[]) {
            // (an older site has none; without an answer the last one stays)
            const d = await getJson<{ mine?: Mine | null }>(`/${encodeURIComponent(org)}/work/api/v1/deadlines`, { cache: 'no-store' }).catch(() => null);
            if (mine !== signIn) return;
            if (d) clocks.patch({ [org]: d.mine ?? null });
        }
    };
    // biome-ignore lint/correctness/useExhaustiveDependencies: asked when the groups change (key)
    useEffect(() => { void load(); }, [key]);
    usePoll(load, orgs.length ? 5 * 60_000 : null);
    useLiveSoon('work', load);
    useReconnect(load);
}
