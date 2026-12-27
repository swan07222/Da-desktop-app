import { useEffect, useRef, useState } from 'react';
import { call } from '../../shared/lib/bridge';
import type { Upload } from './types';

type Answer = { mine: boolean; by: string; away?: boolean };
/** soon: idle so long that the shot is let go in a few minutes; gone: it was (others can take it) */
export type Lapse = '' | 'soon' | 'gone';
// the site lets a shot go after 20 minutes without a sign of life (website review-locks.js); said 5 minutes before
const IDLE_MS = 20 * 60_000;
const WARN_MS = 5 * 60_000;
const TURN_MS = 60_000;

/**
 * Opening a waiting shot takes it, so nobody else decides meanwhile (the website's areas/review/useLock.ts, same rules). It is
 * kept while there is activity or the video plays, and let go when the screen is left (the main process also lets go when the
 * window is closed: backend/team/decide.js). by: who else is reviewing it; taken: they took it from here; newer: a newer version
 * is up; left: the shot is no longer on this desk
 */
export function useLock({ p, on, playing }: { p: Upload; on: boolean; playing: () => boolean }) {
    const [state, set] = useState({ by: '', taken: false, newer: false, left: false, lapse: '' as Lapse });
    const ask = useRef<(take?: boolean) => void>(() => {});
    const isPlaying = useRef(playing);
    isPlaying.current = playing;
    const { desk, taskId, submission } = p;

    useEffect(() => {
        if (!on) return;
        let mine = false;
        let tried = false;
        let alive = true;
        let asking = false;
        let again = false; // the window was closed meanwhile: held again at the first sign of life
        let active = Date.now();
        let renewed = 0; // when the site last said the shot is this person's
        let lapse: Lapse = '';
        const warn = (next: Lapse) => { if (next !== lapse) { lapse = next; set((s) => ({ ...s, lapse: next })); } };
        ask.current = (take = false) => {
            asking = true;
            call<Answer>('review.lock', desk, taskId, { submission, ...(take ? { take: true } : {}) }).then((r) => {
                if (!alive) return;
                again = Boolean(r.away);
                if (r.away) { mine = false; return; }
                const taken = mine && !r.mine;
                mine = r.mine;
                tried = true;
                if (r.mine) renewed = Date.now();
                lapse = '';
                set({ by: r.mine ? '' : r.by, taken, newer: false, left: false, lapse: '' });
            }, (e: { status?: number }) => {
                // said now, not only when the decision is refused; anything else (offline): the next turn asks again
                if (alive && e?.status === 409) set((s) => ({ ...s, newer: true }));
                if (alive && e?.status === 404) set((s) => ({ ...s, left: true }));
            }).finally(() => { asking = false; });
        };
        const seen = () => { active = Date.now(); if ((lapse || again) && !asking) ask.current(); };
        // back in front (it may have been closed to the tray, where the shot was let go)
        const back = () => { active = Date.now(); if (!asking) ask.current(); };
        const events = ['pointermove', 'keydown', 'pointerdown', 'wheel'];
        events.forEach((ev) => document.addEventListener(ev, seen, { passive: true }));
        window.addEventListener('focus', back);
        const turn = setInterval(() => {
            if (isPlaying.current()) active = Date.now();
            if (Date.now() - active < TURN_MS || (tried && !mine && !again)) ask.current();
            else if (mine && renewed) {
                const idle = Date.now() - renewed;
                warn(idle >= IDLE_MS ? 'gone' : idle >= IDLE_MS - WARN_MS ? 'soon' : '');
            }
        }, TURN_MS);
        ask.current();
        return () => {
            alive = false;
            clearInterval(turn);
            events.forEach((ev) => document.removeEventListener(ev, seen));
            window.removeEventListener('focus', back);
            ask.current = () => {};
            void call('review.lock', desk, taskId, { release: true }).catch(() => {});
        };
    }, [desk, taskId, submission, on]);
    return { ...state, take: () => ask.current(true) };
}
