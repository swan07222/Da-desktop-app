// The tasks whose files move now, from any screen (the main process's own transfer events): a row, its details and Studio's page show
// the same progress, after a change of screen too, and an upload on its way is not offered a second time
import { useEffect } from 'react';
import { call, on, type Transfer } from './bridge';
import { createStore, useStore } from './store';

export type Moving = { up?: Transfer; down?: Transfer };
const store = createStore<Record<string, Moving>>({});
const RUNS = new Set<Transfer['state']>(['queued', 'running', 'retry']);

/** One event of a transfer (exported for the tests) */
export function follow(x: Transfer) {
    // a file for the Downloads folder is the dock's alone: only what goes into Studio is a task's own step
    if (!x.taskId || (x.kind === 'down' && !x.studio)) return;
    const all = store.get();
    const was = all[x.taskId];
    if (RUNS.has(x.state)) { store.set({ ...all, [x.taskId]: { ...was, [x.kind]: x } }); return; }
    if (was?.[x.kind]?.id !== x.id) return;
    const left: Moving = { ...was, [x.kind]: undefined };
    const next = { ...all };
    if (left.up || left.down) next[x.taskId] = left; else delete next[x.taskId];
    store.set(next);
}

let started = false;
function start() {
    if (started) return;
    started = true;
    on('transfer', follow);
    on('signed-out', () => store.set({}));
    // what ran before this window (or this screen) was there
    void call<Transfer[]>('transfer.list').then((list) => { for (const x of list || []) follow(x); }, () => { /* the next event says it */ });
}

export const movingNow = () => store.get();
/** What moves for this task */
export function useMoving(taskId: string): Moving | undefined {
    useEffect(start, []);
    return useStore(store, (all) => all[taskId]);
}
/** What moves for every task */
export function useAllMoving() {
    useEffect(start, []);
    return useStore(store);
}
