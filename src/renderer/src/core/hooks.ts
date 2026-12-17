import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createStore, useStore } from './store';
import type { Shared } from './types';

export const SharedContext = createContext<Shared | null>(null);
export const useShared = () => useContext(SharedContext)!;

/** State kept in localStorage. Works (without remembering) where storage is blocked. */
export function useStored<T>(key: string, initial: T): [T, (v: T | ((p: T) => T)) => void] {
    const [value, set] = useState<T>(() => {
        try { const raw = localStorage.getItem(key); return raw === null ? initial : (JSON.parse(raw) as T); } catch { return initial; }
    });
    const save = useCallback((v: T | ((p: T) => T)) => {
        set((p) => {
            const next = typeof v === 'function' ? (v as (p: T) => T)(p) : v;
            try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* private window */ }
            return next;
        });
    }, [key]);
    return [value, save];
}

export function useEvent<K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void) {
    const ref = useRef(fn);
    ref.current = fn;
    useEffect(() => {
        const h = (e: WindowEventMap[K]) => ref.current(e);
        window.addEventListener(type, h);
        return () => window.removeEventListener(type, h);
    }, [type]);
}

/**
 * Files dragged anywhere on the page: true while files are over it (to show a drop zone); onDrop gets the dropped data.
 * Off while enabled is false.
 */
export function useFileDrop(onDrop: (data: DataTransfer) => void, enabled = true) {
    const [drag, setDrag] = useState(false);
    const ref = useRef(onDrop);
    ref.current = onDrop;
    useEffect(() => {
        if (!enabled) return undefined;
        const hasFiles = (e: DragEvent) => Boolean(e.dataTransfer?.types.includes('Files'));
        let depth = 0;
        const enter = (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); depth += 1; setDrag(true); };
        const over = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
        const leave = (e: DragEvent) => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) setDrag(false); };
        const drop = (e: DragEvent) => {
            if (!hasFiles(e)) return;
            e.preventDefault();
            depth = 0;
            setDrag(false);
            ref.current(e.dataTransfer!);
        };
        document.addEventListener('dragenter', enter);
        document.addEventListener('dragover', over);
        document.addEventListener('dragleave', leave);
        document.addEventListener('drop', drop);
        return () => {
            document.removeEventListener('dragenter', enter);
            document.removeEventListener('dragover', over);
            document.removeEventListener('dragleave', leave);
            document.removeEventListener('drop', drop);
        };
    }, [enabled]);
    return drag;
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

/** A function that keeps its identity across renders and calls the latest fn (for children in memo) */
export function useStable<A extends unknown[], R>(fn: (...args: A) => R) {
    const ref = useRef(fn);
    ref.current = fn;
    return useCallback((...args: A) => ref.current(...args), []);
}

/** The #place in the address. */
export function useHash() {
    const [hash, set] = useState(() => location.hash);
    useEvent('hashchange', () => set(location.hash));
    return hash;
}
