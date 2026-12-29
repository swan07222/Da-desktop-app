// The site's JSON about teams, trials, first steps and Projects (/api/v1/…), asked through the main process like every call.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, getJson, post } from '../../shared/lib/api';
import { useReconnect } from '../../shared/lib/live';
import { errorText } from '../../shared/lib/errorText';
import { on } from '../../shared/lib/bridge';
import { createStore, useStore } from '../../shared/lib/store';
import { toast } from '../../shared/ui/overlay';

type TeamRow = { id: string; name: string; section: string; leader: string; parent: string };
export type JoinRequest = { id: string; teamId: string; team: string; name?: string; note: string; at: string };
export type Mine = {
    team: TeamRow | null; canJoin: boolean; admin: boolean; requests: JoinRequest[]; invites: { teamId: string; team: string; by: string; at: string }[];
    manages: (TeamRow & { pending: number })[]; pending: number;
};
export type Found = TeamRow & { members: number; requested: boolean };
export type TeamDetail = {
    team: TeamRow & { leaderId: string; parentId: string };
    members: { id: string; name: string; lead: boolean; co: boolean; reviewer: boolean; canManage: boolean }[];
    invites: { key: string; account: string; at: string; by: string }[];
    subTeams: { id: string; name: string; leaderId: string; leader: string; members: number; canReleaseLeader: boolean }[];
};
export type Trial = {
    level: string; zh: string; en: string; status: string; given: number; approved: number; pass: number; reason: string; note?: string;
    clips?: { id: string; code: string; state: string; note: string; at: string }[];
};
export type MyTrials = { trials: Trial[]; needed: { level: string; zh: string; en: string; note: string }[] };
export type TeamTrials = { levels: { level: string; zh: string; en: string; clips: number; note: string }[]; members: { id: string; name: string; teamId: string; team: string; trials: Trial[] }[] };
export type Step = {
    key: string; state: 'done' | 'current' | 'locked'; stateLabel: string; title: string; body: string; note: string; href: string; action: string;
    guide: string; guideLabel: string; level?: string; productionId?: string;
};
export type Checklist = { show: boolean; complete: boolean; title?: string; progress?: string; done: number; total: number; tutorials?: string; steps: Step[] };
type PostFile = { id: string; name: string; size: number; url: string };
type PostAnswer = { name: string; answer: string; note: string; at: string; chatWith: string };
export type PostRow = {
    id: string; title: string; kind: string; status: string; replyBy: string; expired: boolean; budget: string; excerpt: string; full: boolean;
    mine: boolean; myAnswer: string; files?: number; poster?: string; client?: string; answers?: { can: number; question: number; no: number };
};
export type PostDetail = Omit<PostRow, 'files' | 'answers' | 'myAnswer'> & {
    requirements?: string; files?: PostFile[]; canEdit: boolean; canClose: boolean; canDelete: boolean; canAnswer: boolean;
    myAnswer: { answer: string; note: string } | null; answers?: PostAnswer[];
};
export type Done = { ok: boolean; message?: string; result?: string };

/** The site's words for a refusal (team, trial and hall routes answer { error: code, message }) */
export function why(e: unknown) {
    const m = e instanceof ApiError ? (e.data as { message?: unknown } | null)?.message : '';
    return typeof m === 'string' && m ? m : errorText(e);
}
export const refusal = (e: unknown) => (e instanceof ApiError ? String((e.data as { error?: unknown } | null)?.error || '') : '');

/** A change: what the site says happened is said (also when nothing did). → the answer, or null when refused */
export async function act<T extends Done = Done>(url: string, body: Record<string, unknown> | FormData = {}): Promise<T | null> {
    try {
        const r = await post<T>(url, body);
        if (r?.message) toast(r.message);
        return r;
    } catch (e) {
        toast.error(why(e));
        return null;
    }
}

/** One GET shown on a screen: kept while asked again; error: the site's words */
export function useLoad<T>(url: string) {
    const [state, setState] = useState<{ url: string; data: T | null; error: string; code: string }>({ url, data: null, error: '', code: '' });
    const asked = useRef(0);
    const load = useCallback(async () => {
        const mine = ++asked.current;
        try {
            const data = await getJson<T>(url);
            if (mine === asked.current) setState({ url, data, error: '', code: '' });
        } catch (e) {
            if (mine === asked.current) setState((s) => ({ url, data: s.url === url ? s.data : null, error: why(e), code: refusal(e) }));
        }
    }, [url]);
    useEffect(() => { void load(); return () => { asked.current += 1; }; }, [load]);
    useReconnect(() => void load());
    const here = state.url === url;
    return { data: here ? state.data : null, error: here ? state.error : '', code: here ? state.code : '', reload: load };
}

// ---------- the rail's numbers: what waits for me about teams, and whether the first steps are still open
export const waiting = createStore<{ teams: number; steps: boolean }>({ teams: 0, steps: false });
on('signed-out', () => waiting.set({ teams: 0, steps: false }));
export const useWaiting = () => useStore(waiting);
/** A client-only account has no teams or trials */
export const clientOnly = (roles: string[]) => roles.length > 0 && roles.every((r) => r === 'client');
export async function lookAtWaiting() {
    const [mine, steps] = await Promise.all([
        getJson<Mine>('/api/v1/teams/mine').catch(() => null),
        getJson<Checklist>('/api/v1/onboarding').catch(() => null)
    ]);
    const was = waiting.get();
    const next = { teams: mine ? (mine.pending || 0) + (mine.invites?.length || 0) : was.teams, steps: steps ? Boolean(steps.show) : was.steps };
    if (next.teams !== was.teams || next.steps !== was.steps) waiting.set(next);
}
