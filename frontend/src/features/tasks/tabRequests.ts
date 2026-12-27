export type TaskTab = 'todo' | 'fix' | 'review' | 'approved' | 'final';

/** One scope per group, production and refresh. Never publish a response from a previous scope. */
export function tabRequests<T>(current: TaskTab, hasRows: (k: TaskTab) => boolean,
    load: (k: TaskTab) => Promise<T>, publish: (k: TaskTab, part: T) => void) {
    const requests = new Map<TaskTab, Promise<void>>();
    let disposed = false;
    function select(k: TaskTab) {
        if (disposed || k === current) return;
        if (!requests.has(k)) {
            requests.set(k, load(k).then((part) => { if (!disposed) publish(k, part); }));
        }
        return requests.get(k);
    }
    for (const k of ['todo', 'fix'] as const) if (hasRows(k)) void select(k);
    async function warmHistory() {
        for (const k of ['review', 'approved', 'final'] as const) {
            if (disposed) break;
            if (hasRows(k)) await select(k);
        }
    }
    return { select, warmHistory, dispose() { disposed = true; } };
}
