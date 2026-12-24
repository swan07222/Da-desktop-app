// What a call sounds like and tells: the ring, the knock of someone asking to join, and the host's alerts
import { useEffect, useRef } from 'react';
import { visit } from '../../app/router';
import { t } from '../../shared/i18n/i18n';
import { path } from '../../shared/lib/path';
import { newKnocks } from './callRules';
import type { CallView } from './callTypes';
import { showDesktop } from './desktopNotify';

/** Notes on Web Audio (no sound file): [start s, Hz] each, peak volume, length of one note */
function playTones(ctx: AudioContext, notes: readonly (readonly [number, number])[], peak: number, len: number) {
    const now = ctx.currentTime;
    for (const [i, f] of notes) {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, now + i);
        g.gain.exponentialRampToValueAtTime(peak, now + i + (len > 0.28 ? 0.03 : 0.02));
        g.gain.exponentialRampToValueAtTime(0.0001, now + i + len);
        o.connect(g).connect(ctx.destination);
        o.start(now + i);
        o.stop(now + i + len + 0.02);
    }
}

/** A short two-tone ring while a call rings here; stops when answered or gone */
export function useRing(on: boolean) {
    useEffect(() => {
        if (!on) return;
        let ctx: AudioContext | null = null;
        try { ctx = new AudioContext(); } catch { return; }
        const beep = () => { if (ctx && ctx.state !== 'closed') playTones(ctx, [[0, 660], [0.35, 880]], 0.08, 0.3); };
        beep();
        const timer = setInterval(beep, 2200);
        return () => { clearInterval(timer); void ctx?.close(); };
    }, [on]);
}

/** A short two-note chime: someone asks to join the meeting (hosts) */
function chime() {
    let ctx: AudioContext | null = null;
    try { ctx = new AudioContext(); } catch { return; }
    playTones(ctx, [[0, 880], [0.18, 1175]], 0.07, 0.25);
    setTimeout(() => void ctx?.close(), 800);
}

/** Ask the browser for notifications (call from a click): hosts hear about people asking to join while in another tab */
export function askAlerts() {
    try {
        if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
    } catch { /* not supported */ }
}

/**
 * Waiting-room alerts for hosts: a short sound and (if the browser allows) a notification, once for each person each time
 * they ask to join (asking again after leaving the lobby counts anew)
 */
export function LobbyAlerts({ call }: { call: CallView }) {
    const before = useRef<Set<string>>(new Set((call.room?.waiting || []).map((p) => p.id)));
    const waiting = call.room?.waiting || [];
    const ids = waiting.map((p) => p.id).join(',');
    // biome-ignore lint/correctness/useExhaustiveDependencies: ids (the waiting people as a string) stands for waiting, which is a new array each render
    useEffect(() => {
        const now = waiting.map((p) => p.id);
        const fresh = newKnocks(before.current, now);
        before.current = new Set(now);
        if (!fresh.length) return;
        chime();
        for (const id of fresh) {
            const p = waiting.find((x) => x.id === id);
            showDesktop(t('calls.meet.alertTitle'), t('calls.meet.alertBody', { name: p?.name || '—', title: call.room?.title || t('calls.meet.untitled') }), `m3d-knock-${call.id}-${id}-${Date.now()}`, () => {
                window.focus();
                if (call.room?.code) void visit(path`/meet/${call.room.code}`);
            });
        }
    }, [ids]);
    return null;
}
