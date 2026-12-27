import { useEffect, useRef, useState } from 'react';
import { call, on } from './bridge';

/**
 * The site's live events, the way its pages use them (website app/src/core/live.ts). The main process keeps the one live
 * connection (backend/net/live.js) and passes each event on ('live' { event, data }); its state comes as 'live-state'.
 */
type Handler = (data: Record<string, unknown>) => void;
const handlers = new Map<string, Set<Handler>>();
const states = new Set<(on: boolean) => void>();
let connected = false;
let opens = 0;
let started = false;
/** The site was out of reach at some time since the start: what was asked for then got no answer */
let wasAway = false;

// The window hidden to the tray or minimised: the main process says so ('window-shown'), as the page is not throttled there
// and its own document.hidden stays false
let shown = true;
const shownAgain = new Set<() => void>();
export const isHidden = () => document.hidden || !shown;
// from the start: a window that starts in the tray is told once, when its page is there
on('window-shown', (d) => {
    const was = shown;
    shown = d?.shown !== false;
    if (shown && !was) shownAgain.forEach((f) => f());
});
/** Something put off while the window was hidden, done when it is seen again; answers how to stop listening */
export function onShown(fn: () => void) {
    shownAgain.add(fn);
    document.addEventListener('visibilitychange', fn);
    return () => { shownAgain.delete(fn); document.removeEventListener('visibilitychange', fn); };
}

const setConnected = (up: boolean) => {
    if (up === connected) return;
    connected = up;
    if (up) opens += 1;
    states.forEach((f) => f(up));
};

/** Listens to the main process (once) */
export function startLive() {
    if (started) return;
    started = true;
    on('live', (m: { event: string; data: Record<string, unknown> }) => {
        const set = handlers.get(m?.event);
        if (set) for (const h of set) { try { h(m.data || {}); } catch { /* one page's error is not the others' */ } }
    });
    on('live-state', (up: boolean) => setConnected(Boolean(up)));
    on('net', (x) => { if (typeof x === 'boolean' ? !x : x?.online === false) wasAway = true; });
    void call<{ live?: boolean; online?: boolean }>('app.info').then((i) => {
        if (i.online === false) wasAway = true;
        if (i.live) { opens = Math.max(opens, 1); setConnected(true); }
    }).catch(() => {});
}

/** Typing hints go up the main process's connection */
export function liveSend(type: string, data: Record<string, unknown>): boolean {
    if (type !== 'chat.typing' || !connected) return false;
    void call('chat.typing', String(data.id || ''), Boolean(data.on)).catch(() => {});
    return true;
}

export type LiveType = 'chat' | 'accounts' | 'notice' | 'call' | 'work' | 'review' | 'dispatch' | 'now';
export function useLive(type: LiveType, fn: Handler) {
    const ref = useRef(fn);
    ref.current = fn;
    useEffect(() => {
        const h: Handler = (d) => ref.current(d);
        if (!handlers.has(type)) handlers.set(type, new Set());
        handlers.get(type)!.add(h);
        return () => { handlers.get(type)!.delete(h); };
    }, [type]);
}
export function useLiveSoon(type: LiveType, fn: () => unknown) {
    const ref = useRef(fn);
    ref.current = fn;
    const soon = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    // told while the window was hidden: asked for once it is seen again
    const missed = useRef(false);
    const run = () => void Promise.resolve().then(() => ref.current()).catch(() => { /* the next push or poll tries again */ });
    const later = useRef(run);
    later.current = run;
    useEffect(() => {
        const off = onShown(() => { if (missed.current && !isHidden()) { missed.current = false; later.current(); } });
        return () => { off(); clearTimeout(soon.current); };
    }, []);
    useLive(type, () => {
        if (soon.current !== undefined) return;
        soon.current = setTimeout(() => {
            soon.current = undefined;
            if (isHidden()) missed.current = true; else run();
        }, 300 + Math.random() * 700);
    });
}
export function useConnected() {
    const [up, setUp] = useState(connected);
    useEffect(() => { setUp(connected); states.add(setUp); return () => { states.delete(setUp); }; }, []);
    return up;
}
/** The connection is back: after it was lost, or for the first time when the app started without the site */
export function useReconnect(fn: () => unknown) {
    const up = useConnected();
    const ref = useRef(fn);
    ref.current = fn;
    const was = useRef(up);
    useEffect(() => {
        if (up && !was.current && (opens > 1 || wasAway)) void ref.current();
        was.current = up;
    }, [up]);
}
/** hidden: also while nobody sees the window (what has to be noticed then, such as a call) */
export function usePoll(fn: () => unknown, ms: number | null, hidden = false) {
    const ref = useRef(fn);
    ref.current = fn;
    useEffect(() => {
        if (!ms) return;
        let busy = false;
        const run = () => {
            if ((!hidden && isHidden()) || busy) return;
            busy = true;
            void Promise.resolve().then(() => ref.current()).catch(() => { /* next tick tries again */ }).finally(() => { busy = false; });
        };
        const t = setInterval(run, ms);
        const off = onShown(run);
        return () => { clearInterval(t); off(); };
    }, [ms, hidden]);
}

/**
 * A picture of the site: gone when it did not come, until it is asked for again (by hand, or by itself when the connection is back)
 * or has another address (src)
 */
export function usePicture(src = '') {
    const [lost, setLost] = useState<string | null>(null);
    const again = () => setLost(null);
    useReconnect(again);
    return { gone: lost === src, lost: () => setLost(src), again };
}
