import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import { useEvent } from '../../shared/lib/hooks';
import { createStore, useStore, type Store } from '../../shared/lib/store';
import { w } from '../../shared/i18n/words';
import { cx, Ic } from '../../shared/ui/bits';
import { clock, stepFrame } from './rules';

export type PlayerHandle = {
    video: () => HTMLVideoElement | null;
    time: () => number;
    /** stops at this moment, in view */
    jump: (t: number) => void;
};
type At = { t: number; dur: number; paused: boolean };

const RATES = [0.25, 0.5, 1];
/** the speed stays for the next shots too */
let lastRate = 1;

const FIELD = 'textarea, select, [contenteditable="true"], input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="button"])';
export const typingIn = (el: EventTarget | null) => el instanceof Element && Boolean(el.closest(FIELD));
/** A key that is not for this screen: used already, with Ctrl or Alt, an input method's own, or a dialog or menu is open */
export const notOurs = (e: KeyboardEvent) => e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey
    || Boolean(document.querySelector('dialog[open], [role="menu"]'));
/** A pressed button leaves the keyboard's place alone: Space goes on playing the video after "one frame forward" was clicked */
const stay = (e: { preventDefault: () => void }) => e.preventDefault();

const PlayButton = ({ at, onClick }: { at: Store<At>; onClick: () => void }) => {
    const paused = useStore(at, (x) => x.paused);
    const text = paused ? w().rvPlay : w().rvPause;
    return <button type="button" className="btn btn-icon rv-play" aria-label={text} title={text} onMouseDown={stay} onClick={onClick}><Ic name={paused ? 'play' : 'pause'} /></button>;
};
const Clock = ({ at }: { at: Store<At> }) => {
    const { t, dur } = useStore(at);
    return <span className="rv-clock"><b>{clock(t)}</b> / {dur ? clock(dur) : '–'}</span>;
};
/** The bar under the picture; ticks: where something is marked or noted */
function SeekBar({ at, ticks, onSeek }: { at: Store<At>; ticks: number[]; onSeek: (t: number) => void }) {
    const { t, dur } = useStore(at);
    return (
        <div className="rv-seek">
            <input type="range" min={0} max={dur || 1} step={0.01} value={Math.min(t, dur || 1)} disabled={!dur} aria-label={w().rvPosition} aria-valuetext={clock(t)} onChange={(e) => onSeek(Number(e.target.value))} />
            {dur > 0 && ticks.filter((x) => x <= dur).map((x) => <span key={x} className="rv-tick" aria-hidden="true" style={{ left: `calc(8px + (100% - 16px) * ${x / dur})` }} />)}
        </div>
    );
}

/**
 * The upload's video: play, one frame and one second back and forward, slower. Space plays, the arrow keys step (a second, with
 * Shift a frame), unless a field has the keyboard. note: said over the bar (which video this is, when it is not the comparison)
 */
export function Player({ ref, src, name, fps, ticks, large, onLarge, note, children }: {
    ref: Ref<PlayerHandle>; src: string; name: string; fps: number; ticks: number[]; large: boolean; onLarge: () => void; note?: ReactNode; children?: ReactNode;
}) {
    const t = w();
    const video = useRef<HTMLVideoElement>(null);
    // where the video is, outside React's state: a frame draws the bar and the time again, not the whole player
    const [at] = useState(() => createStore<At>({ t: 0, dur: 0, paused: true }));
    const [rate, setRate] = useState(lastRate);
    const [bad, setBad] = useState(false);
    const wanted = useRef<number | null>(null); // a jump asked for before the video was there

    const paint = () => {
        const v = video.current;
        if (!v) return;
        const o = at.get();
        const n = { t: v.currentTime || 0, dur: Number.isFinite(v.duration) ? v.duration : o.dur, paused: v.paused };
        if (n.t !== o.t || n.dur !== o.dur || n.paused !== o.paused) at.set(n);
    };
    const drawn = useRef(paint);
    drawn.current = paint;
    useEffect(() => {
        const v = video.current;
        if (!v?.requestVideoFrameCallback) return;
        let id = 0;
        const frame = () => { drawn.current(); id = v.requestVideoFrameCallback(frame); };
        id = v.requestVideoFrameCallback(frame);
        return () => v.cancelVideoFrameCallback(id);
    }, []);

    // larger or smaller: the picture stays in view
    // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the size changes
    useEffect(() => { video.current?.scrollIntoView({ block: 'nearest' }); }, [large]);

    const seek = (to: number) => {
        const v = video.current;
        if (!v) return;
        if (v.readyState < 1) { wanted.current = to; return; }
        v.currentTime = Math.min(Math.max(0, to), Number.isFinite(v.duration) ? v.duration : to);
        paint();
    };
    const jump = (to: number) => { video.current?.pause(); seek(to); };
    useImperativeHandle(ref, () => ({
        video: () => video.current,
        time: () => video.current?.currentTime || 0,
        jump: (to) => { jump(to); video.current?.scrollIntoView({ block: 'nearest' }); }
    }));

    const toggle = () => {
        const v = video.current;
        if (!v || bad) return;
        if (v.paused) v.play().catch(() => {}); else v.pause();
    };
    const seconds = (n: number) => jump((video.current?.currentTime || 0) + n);
    const frames = (n: number) => jump(stepFrame(video.current?.currentTime || 0, n, fps, video.current?.duration || 0));

    useEvent('keydown', (e) => {
        if (!src || notOurs(e) || typingIn(e.target)) return;
        // on a button, a box or a link Space is its own
        if (e.key === ' ' && e.target instanceof Element && e.target.closest('button, a[href], summary, input:not([type="range"])')) return;
        const act = e.key === ' ' ? toggle
            : e.key === 'ArrowLeft' ? () => (e.shiftKey ? frames(-1) : seconds(-1))
                : e.key === 'ArrowRight' ? () => (e.shiftKey ? frames(1) : seconds(1)) : null;
        if (!act) return;
        e.preventDefault();
        act();
    });

    const loaded = () => {
        const v = video.current!;
        v.playbackRate = rate;
        if (wanted.current !== null) { const to = wanted.current; wanted.current = null; seek(to); }
        paint();
    };
    const step = (text: string, title: string, run: () => void) => <button type="button" className="btn btn-small" title={title} onMouseDown={stay} onClick={run}>{text}</button>;

    return (
        <section className="rv-player" aria-label={name}>
            <div className="rv-screen">
                {/* biome-ignore lint/a11y/useMediaCaption: a shot's video has no speech */}
                <video ref={video} src={src} preload="auto" playsInline muted aria-label={name} onClick={toggle} onTimeUpdate={paint} onLoadedMetadata={loaded}
                    onSeeked={paint} onPlay={paint} onPause={paint} onDurationChange={paint} onError={() => setBad(true)} onLoadedData={() => setBad(false)} />
                {bad && (
                    <div className="rv-novideo" role="alert">
                        <p>{t.rvVideoFailed}</p>
                        <button type="button" className="btn" onClick={() => { setBad(false); video.current?.load(); }}>{t.retry}</button>
                    </div>
                )}
            </div>
            {note && <p className="rv-which">{note}</p>}
            <SeekBar at={at} ticks={ticks} onSeek={seek} />
            <div className="rv-bars">
                <div className="rv-bar">
                    <PlayButton at={at} onClick={toggle} />
                    {step(t.rvSecondsText(-1), t.rvSecondBack, () => seconds(-1))}
                    {step(`‹ ${t.rvFrame}`, t.rvFrameBack, () => frames(-1))}
                    {step(`${t.rvFrame} ›`, t.rvFrameNext, () => frames(1))}
                    {step(t.rvSecondsText(1), t.rvSecondNext, () => seconds(1))}
                    <Clock at={at} />
                </div>
                <div className="rv-bar">
                    {children}
                    <span className="rv-speed" role="group" aria-label={t.rvSpeed}>
                        {RATES.map((r) => (
                            <button key={r} type="button" className={cx('btn btn-small', r === rate && 'is-on')} aria-pressed={r === rate} onMouseDown={stay}
                                onClick={() => { lastRate = r; setRate(r); if (video.current) video.current.playbackRate = r; }}>{r}×</button>
                        ))}
                    </span>
                    <button type="button" className="btn btn-small" title={large ? undefined : t.rvLargerTitle} onMouseDown={stay} onClick={onLarge}>{large ? t.rvSmaller : t.rvLarger}</button>
                </div>
            </div>
            <p className="rv-keys">{t.rvKeys}</p>
        </section>
    );
}
