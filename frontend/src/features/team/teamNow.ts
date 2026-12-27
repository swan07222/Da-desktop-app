// Team now: what each tasker is doing in Ybtianke Studio right now, for their team leader and for admins (website
// modules/apps/now.js). The list comes from the main process (team.now: the site's GET /api/v1/app/now); each change after that comes live ('now'), one person at a time.
import { call, on } from '../../shared/lib/bridge';
import { createStore, useStore } from '../../shared/lib/store';
import { errorText } from '../../shared/lib/errorText';

/** One tasker (backend modules/apps/now.js view): at is the last report. studioOpen false: closed since, the rest is what was last known */
export type Tasker = {
    accountId: string; name: string; teamId: string; studioOpen: boolean; taskId: string; code: string;
    step: '' | 'choose' | 'prepare' | 'work' | 'check'; checking: boolean; score: number | null;
    outcome: '' | 'passed' | 'problems' | 'unfinished' | 'cancelled'; active: boolean; at: string;
};

type State = { allowed: boolean | null; list: Tasker[]; error: string; loadedAt: number };
export const teamNow = createStore<State>({ allowed: null, list: [], error: '', loadedAt: 0 });
export const useTeamNow = () => useStore(teamNow);
export const useCanWatch = () => useStore(teamNow, (s) => Boolean(s.allowed));

let generation = 0;
let asking: Promise<boolean> | null = null;
/** Whether this account may watch anyone (a team leader or an admin): asked once per sign-in; a 403 hides Team now */
export function canWatch(): Promise<boolean> {
    if (teamNow.get().allowed !== null) return Promise.resolve(Boolean(teamNow.get().allowed));
    if (asking) return asking;
    const started = generation;
    const request = loadTeamNow().then(() => started === generation && Boolean(teamNow.get().allowed))
        .finally(() => { if (asking === request) asking = null; });
    asking = request;
    return request;
}

export type TeamNowAnswer = { ok?: boolean; allowed?: boolean; fetchedAt?: string | number; taskers?: Tasker[] };
type Answer = TeamNowAnswer;
const took = (r: Answer | null) => {
    const at = r?.fetchedAt ? new Date(r.fetchedAt).getTime() : Date.now();
    teamNow.set({ allowed: r?.allowed !== false, list: r?.allowed === false ? [] : r?.taskers || [], error: '', loadedAt: Number.isFinite(at) ? at : Date.now() });
};
// the main process asks the site again by itself and tells every answer ('team-now')
on('team-now', (r: Answer) => { if (r && (r.taskers || r.allowed === false)) took(r); });

export async function loadTeamNow() {
    const started = generation;
    try {
        const result = await call<Answer>('team.now');
        if (started === generation) took(result);
    } catch (e) {
        if (started !== generation) return;
        const err = e as { status?: number; zh?: string; en?: string; message?: string };
        // not a team leader or an admin: Team now is not for this account
        if (err?.status === 403 || err?.status === 404) { teamNow.set({ allowed: false, list: [], error: '', loadedAt: Date.now() }); return; }
        teamNow.patch({ error: errorText(e) });
    }
}

/** Signing out: asked again for the next account */
export function forgetTeamNow() {
    generation++;
    asking = null;
    teamNow.set({ allowed: null, list: [], error: '', loadedAt: 0 });
}

/** Who needs a look first: a failed check, then long idle, then a check running, then the rest, and last who closed Studio (by name) */
export function attention(x: Tasker, now = Date.now()) {
    if (!x.studioOpen) return 4;
    if (x.outcome === 'problems') return 0;
    if (!x.active && x.at && now - new Date(x.at).getTime() > 15 * 60_000) return 1;
    if (x.checking) return 2;
    return 3;
}
