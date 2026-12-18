import { useEffect, useRef, useState } from 'react';
import { call, on } from '../bridge';

/**
 * The site's live events, the way its pages use them (website app/src/core/live.ts). The main process keeps the one live
 * connection (src/main/net/live.js) and passes each event on ('live' { event, data }); its state comes as 'live-state'.
 */
type Handler = (data: Record<string, unknown>) => void;
type Reply = { ref: number; ok: boolean; error?: string } & Record<string, unknown>;
const handlers = new Map<string, Set<Handler>>();
const states = new Set<(on: boolean) => void>();
let connected = false;
let opens = 0;
let started = false;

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
    void call<{ live?: boolean }>('app.info').then((i) => { if (i.live) { opens = Math.max(opens, 1); setConnected(true); } }).catch(() => {});
}
export function endLive() { /* the main process keeps the connection */ }

/** Typing hints go up the main process's connection */
export function liveSend(type: string, data: Record<string, unknown>): boolean {
    if (type !== 'chat.typing' || !connected) return false;
    void call('chat.typing', String(data.id || ''), Boolean(data.on)).catch(() => {});
    return true;
}
/** No asking over the connection here: callers use the HTTP way (core/api) */
export function liveAsk(_type: string, _data: Record<string, unknown>, _ms = 15000): Promise<Reply> | null { return null; }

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
    useEffect(() => () => clearTimeout(soon.current), []);
    useLive(type, () => {
        if (soon.current !== undefined) return;
        soon.current = setTimeout(() => {
            soon.current = undefined;
            if (!document.hidden) void Promise.resolve().then(() => ref.current()).catch(() => { /* the next push or poll tries again */ });
        }, 300 + Math.random() * 700);
    });
}
export function useConnected() {
    const [up, setUp] = useState(connected);
    useEffect(() => { setUp(connected); states.add(setUp); return () => { states.delete(setUp); }; }, []);
    return up;
}
export function useReconnect(fn: () => unknown) {
    const up = useConnected();
    const ref = useRef(fn);
    ref.current = fn;
    const was = useRef(up);
    useEffect(() => {
        if (up && !was.current && opens > 1) void ref.current();
        was.current = up;
    }, [up]);
}
export function usePoll(fn: () => unknown, ms: number | null) {
    const ref = useRef(fn);
    ref.current = fn;
    useEffect(() => {
        if (!ms) return;
        let busy = false;
        const run = () => {
            if (document.hidden || busy) return;
            busy = true;
            void Promise.resolve().then(() => ref.current()).catch(() => { /* next tick tries again */ }).finally(() => { busy = false; });
        };
        const t = setInterval(run, ms);
        document.addEventListener('visibilitychange', run);
        return () => { clearInterval(t); document.removeEventListener('visibilitychange', run); };
    }, [ms]);
}
