import { useSyncExternalStore } from 'react';

/** State kept outside React (for the whole tab, across pages): changed with set / patch, shown with useStore. */
export type Store<T> = {
    get: () => T;
    /** quiet: no one is told (while rendering, when the reader takes the new state right after) */
    set: (next: T, quiet?: boolean) => void;
    patch: (change: Partial<T>) => void;
    subscribe: (f: () => void) => () => void;
};

export function createStore<T>(initial: T): Store<T> {
    let value = initial;
    const subs = new Set<() => void>();
    const set = (next: T, quiet = false) => {
        value = next;
        if (!quiet) subs.forEach((f) => f());
    };
    return {
        get: () => value,
        set,
        patch: (change) => set({ ...value, ...change }),
        subscribe: (f) => { subs.add(f); return () => { subs.delete(f); }; }
    };
}

/** The store's state, or the part pick takes from it (re-renders when that changes) */
export function useStore<T>(store: Store<T>): T;
export function useStore<T, U>(store: Store<T>, pick: (s: T) => U): U;
export function useStore<T, U>(store: Store<T>, pick?: (s: T) => U) {
    return useSyncExternalStore(store.subscribe, () => (pick ? pick(store.get()) : store.get()));
}
