// The microphone check on a meeting's join screen (split from MeetPage.tsx, review item 176)
import { useEffect, useRef, useState } from 'react';
import { useCalls } from './callStore';
import { t } from '../../shared/i18n/i18n';
import { cx, Ic } from '../../shared/ui/bits';

const JOINED = 'm3d.meet.joinedBefore';
/** Whether this browser has joined a meeting before (the device checks start folded then) */
export function joinedBefore() { try { return localStorage.getItem(JOINED) === '1'; } catch { return false; } }
export function markJoined() { try { localStorage.setItem(JOINED, '1'); } catch { /* private window */ } }

/** Microphone check before joining: a level bar from the microphone (asked for only when pressed), stopped when leaving */
export function MicCheck() {
    const mic = useCalls((x) => x.devices.mic);
    const [level, setLevel] = useState(-1);
    // the bar moves every frame through its element; the state (and the meter's value) only in steps of 10, so React renders a few times a second
    const bar = useRef<HTMLSpanElement>(null);
    const stop = useRef<() => void>(() => {});
    const starting = useRef(false);
    const gone = useRef(false);
    useEffect(() => { gone.current = false; return () => { gone.current = true; stop.current(); }; }, []);
    const start = async () => {
        if (starting.current) return; // a second click before the browser answers: one microphone stream only
        starting.current = true;
        try {
            // the microphone picked below (or the browser's default)
            const stream = await navigator.mediaDevices.getUserMedia({ audio: mic ? { deviceId: { ideal: mic } } : true });
            if (gone.current) { stream.getTracks().forEach((x) => x.stop()); return; }
            const ctx = new AudioContext();
            const an = ctx.createAnalyser();
            an.fftSize = 512;
            ctx.createMediaStreamSource(stream).connect(an);
            const data = new Uint8Array(an.fftSize);
            let raf = 0;
            const tick = () => {
                an.getByteTimeDomainData(data);
                let peak = 0;
                for (const v of data) peak = Math.max(peak, Math.abs(v - 128));
                const now = Math.min(100, Math.round((peak / 128) * 160));
                if (bar.current) bar.current.style.width = `${now}%`;
                setLevel(Math.round(now / 10) * 10);
                raf = requestAnimationFrame(tick);
            };
            tick();
            stop.current = () => { cancelAnimationFrame(raf); stream.getTracks().forEach((x) => x.stop()); void ctx.close(); };
        } catch {
            setLevel(-2);
        } finally {
            starting.current = false;
        }
    };
    // another microphone picked while checking: check that one
    const first = useRef(true);
    // biome-ignore lint/correctness/useExhaustiveDependencies: starts again only when another microphone (mic) is chosen; level and start are read as they are then
    useEffect(() => {
        if (first.current) { first.current = false; return; }
        if (level < 0) return;
        stop.current();
        stop.current = () => {};
        void start();
    }, [mic]);
    // refused or no microphone: the button stays, to try again after allowing it
    if (level < 0) {
        return (
            <div>
                {level === -2 && <p className="ac-state-tag is-bad" role="alert">{t('calls.error.mic')}</p>}
                <button type="button" className="btn" onClick={() => void start()}><Ic name="mic" />{level === -2 ? t('common.tryAgain') : t('calls.meet.checkMic')}</button>
            </div>
        );
    }
    return (
        <div>
            <p className="meet-muted">{t('calls.meet.speakNow')}</p>
            <div className={cx('meet-level')} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={level} aria-label={t('calls.meet.micLevel')}><span ref={bar} style={{ width: `${level}%` }} /></div>
        </div>
    );
}
