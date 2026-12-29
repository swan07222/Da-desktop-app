import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createStore, useStore } from './store';
import type { Shared } from './types';

export const SharedContext = createContext<Shared | null>(null);
export const useShared = () => useContext(SharedContext)!;
/** The review fee in percent, as the site has it now */
export const useFeePct = () => useShared()?.site?.feePct ?? 3;

export function useEvent<K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void) {
    const ref = useRef(fn);
    ref.current = fn;
    useEffect(() => {
        const h = (e: WindowEventMap[K]) => ref.current(e);
        window.addEventListener(type, h);
        return () => window.removeEventListener(type, h);
    }, [type]);
}

/** Re-renders every ms (countdowns, "5 min ago"). */
export function useNow(ms: number) {
    const [now, set] = useState(() => Date.now());
    useEffect(() => { const t = setInterval(() => set(Date.now()), ms); return () => clearInterval(t); }, [ms]);
    return now;
}

// One clock for the page, ticking every 30 s while something reads it
const clock = createStore(Date.now());
let clockUsers = 0;
let clockTimer: ReturnType<typeof setInterval> | undefined;
/**
 * The time, every 30 s, for countdowns in long lists. pick (returning a plain value) takes only what is shown from it:
 * the component re-renders when that changes, not on every tick.
 */
export function useClock(): number;
export function useClock<T>(pick: (now: number) => T): T;
export function useClock<T>(pick?: (now: number) => T) {
    useEffect(() => {
        if (clockUsers++ === 0) {
            clock.set(Date.now());
            clockTimer = setInterval(() => clock.set(Date.now()), 30000);
        }
        return () => { if (--clockUsers === 0) clearInterval(clockTimer); };
    }, []);
    return useStore(clock, (now): T | number => (pick ? pick(now) : now));
}

/** Whether a media query holds now, "(max-width: 1100px)" (followed while the window is resized) */
export function useMedia(query: string) {
    const list = useMemo(() => matchMedia(query), [query]);
    return useSyncExternalStore(
        useCallback((f: () => void) => { list.addEventListener('change', f); return () => list.removeEventListener('change', f); }, [list]),
        () => list.matches
    );
}

/** A function that keeps its identity across renders and calls the latest fn (for children in memo) */
export function useStable<A extends unknown[], R>(fn: (...args: A) => R) {
    const ref = useRef(fn);
    ref.current = fn;
    return useCallback((...args: A) => ref.current(...args), []);
}

/**
 * Whether the component is still on screen, for async handlers: `const alive = useMounted(); … await x; if (!alive()) return;`
 * (no state set after it is gone)
 */
export function useMounted() {
    const on = useRef(false);
    useEffect(() => { on.current = true; return () => { on.current = false; }; }, []);
    return useCallback(() => on.current, []);
}
