/**
 * One poll of a work group's live.json for every Tasks section on screen (the four tabs used to each ask it). The sections
 * of a group (and project) share one feed: one request at a time, its answer handed to each; the stamp (v: the shots as last
 * seen) moves on only when every section took the change, so none misses one. New rows in a section start the feed over
 * (stamp cleared; an answer on its way is still handed out, but does not set the stamp).
 */
export type LiveUpload = {
    taskId: string; mine: boolean; validating?: boolean; paused?: boolean; pct: number; memberName: string; size: number; received: number;
    state: 'receiving' | 'queued' | 'checking' | 'done' | 'failed'; ahead: number; ok?: boolean; text: string;
};
export type Live = {
    v?: string; phases?: Record<string, string>; states?: Record<string, string>; claims?: Record<string, { state: string; at: string; late: boolean }>;
    taskIds?: string[]; uploads?: LiveUpload[]; counts?: Record<string, number>;
    /** my open shots against the limit (max 0: none), sent with the shots when they changed */
    mine?: { open: number; max: number } | null;
};
/** A section's way to take an answer: true when it took all of it (false: some rows were left for the next round) */
export type Taker = { current: (d: Live) => boolean };
type Feed = { org: string; production: string; takers: Set<Taker>; stamp: string; gen: number; inflight: Promise<void> | null; inflightGen: number };

export function createFeeds(fetchLive: (url: string) => Promise<Live | null>) {
    const feeds = new Map<string, Feed>();
    const keyOf = (org: string, production: string) => `${org}\n${production}`;
    const feedOf = (org: string, production: string) => {
        const key = keyOf(org, production);
        let f = feeds.get(key);
        if (!f) { f = { org, production, takers: new Set(), stamp: '', gen: 0, inflight: null, inflightGen: -1 }; feeds.set(key, f); }
        return f;
    };
    return {
        /** A section listens; the returned function stops it (the feed goes with its last section) */
        join(org: string, production: string, taker: Taker) {
            const f = feedOf(org, production);
            f.takers.add(taker);
            return () => {
                f.takers.delete(taker);
                if (!f.takers.size && feeds.get(keyOf(org, production)) === f) feeds.delete(keyOf(org, production));
            };
        },
        /** Ask now (a request already on its way for the same feed is shared) */
        poll(org: string, production: string): Promise<void> {
            const f = feedOf(org, production);
            if (f.inflight && f.inflightGen === f.gen) return f.inflight;
            const gen = f.gen;
            const q = new URLSearchParams();
            if (f.stamp) q.set('v', f.stamp);
            // the project (A layer): only the picked project's changes and counts, so the tab numbers do not jump back to the whole group; '' = every project
            q.set('production', production);
            const run = fetchLive(`/${encodeURIComponent(org)}/work/live.json?${q.toString()}`).catch(() => null).then((d) => {
                if (!d) return;
                let all = true;
                for (const t of [...f.takers]) { try { if (!t.current(d)) all = false; } catch { all = false; } }
                if (d.v && all && gen === f.gen) f.stamp = d.v;
            }).finally(() => { if (f.inflight === run) f.inflight = null; });
            f.inflight = run;
            f.inflightGen = gen;
            return run;
        },
        /** New rows: the shots are asked for in full again (an answer on its way does not set the stamp) */
        reset(org: string, production: string) {
            const f = feeds.get(keyOf(org, production));
            if (!f) return;
            f.gen += 1;
            f.stamp = '';
        },
        /** For tests: what a feed holds */
        peek(org: string, production: string) {
            const f = feeds.get(keyOf(org, production));
            return f ? { takers: f.takers.size, stamp: f.stamp } : null;
        }
    };
}
