import { useEffect, useRef, useState, type RefObject } from 'react';
import { t } from '../../shared/i18n/i18n';
import { cx } from '../../shared/ui/bits';

const MODES = ['both', 'wipe', 'raw', 'final'] as const;
/** Two decoders never run exactly together: the follower is moved only when it is off by more than this while playing */
const SLACK = 0.08;

/** One video follows another: play, pause, seeking (also while the bar is dragged) and speed; paused, both show the same frame */
function useFollow(leader: RefObject<HTMLVideoElement | null>, follower: RefObject<HTMLVideoElement | null>) {
    useEffect(() => {
        const [a, b] = [leader.current, follower.current];
        if (!a || !b) return;
        const align = () => { if (b.readyState >= 1 && Math.abs(b.currentTime - a.currentTime) > (a.paused ? 0.001 : SLACK)) b.currentTime = a.currentTime; };
        const play = () => { align(); b.play().catch(() => {}); };
        const speed = () => { b.playbackRate = a.playbackRate; };
        const ready = () => { speed(); b.currentTime = a.currentTime; if (!a.paused) b.play().catch(() => {}); };
        const events: [string, () => void][] = [['play', play], ['pause', () => { b.pause(); align(); }], ['seeking', align], ['ratechange', speed], ['timeupdate', () => { if (!a.paused) align(); }]];
        for (const [name, fn] of events) a.addEventListener(name, fn);
        b.addEventListener('loadedmetadata', ready);
        if (b.readyState >= 1) ready();
        return () => {
            for (const [name, fn] of events) a.removeEventListener(name, fn);
            b.removeEventListener('loadedmetadata', ready);
            b.pause();
        };
    }, [leader, follower]);
}

/** Moves the leading video while it is out of sight (only the original is shown, and that one follows) */
function Seek({ main }: { main: RefObject<HTMLVideoElement | null> }) {
    const [at, setAt] = useState({ t: 0, dur: 0 });
    useEffect(() => {
        const v = main.current;
        if (!v) return;
        const read = () => setAt({ t: v.currentTime || 0, dur: Number.isFinite(v.duration) ? v.duration : 0 });
        read();
        const names = ['timeupdate', 'seeking', 'loadedmetadata', 'durationchange'];
        for (const name of names) v.addEventListener(name, read);
        return () => { for (const name of names) v.removeEventListener(name, read); };
    }, [main]);
    return <input type="range" min={0} max={at.dur || 1} step="any" value={at.t} disabled={!at.dur} aria-label={t('work.pair.time')} onChange={(e) => { if (main.current) main.current.currentTime = Number(e.target.value); }} />;
}

/**
 * The original and the finished video of a pair, playing as one: beside each other, or one over the other with a line to drag.
 * The finished one has the controls and leads. main: the leading video, for comments at a moment
 */
export function Pair({ url, main }: { url: (side: 'raw' | 'final') => string; main: RefObject<HTMLVideoElement | null> }) {
    const [mode, setMode] = useState<(typeof MODES)[number]>('both');
    const [line, setLine] = useState(50);
    const raw = useRef<HTMLVideoElement>(null);
    useFollow(main, raw);
    return (
        <div className={cx('wo-pair', `is-${mode}`)}>
            <div className="wo-pair-modes" role="group" aria-label={t('work.pair.view')}>
                {MODES.map((m) => <button key={m} type="button" className="btn btn-small" aria-pressed={mode === m} onClick={() => setMode(m)}>{t(`work.pair.${m}`)}</button>)}
            </div>
            <div className="wo-pair-stage">
                <figure><video ref={raw} src={url('raw')} muted playsInline preload="metadata" /><figcaption>{t('work.pair.raw')}</figcaption></figure>
                <figure style={mode === 'wipe' ? { clipPath: `inset(0 0 0 ${line}%)` } : undefined}>
                    <video ref={main} src={url('final')} controls={mode !== 'wipe'} playsInline preload="metadata" /><figcaption>{t('work.pair.final')}</figcaption>
                </figure>
                {mode === 'wipe' && <i className="wo-pair-line" style={{ left: `${line}%` }} aria-hidden="true" />}
            </div>
            {(mode === 'wipe' || mode === 'raw') && (
                <div className="wo-pair-wipe">
                    <button type="button" className="btn btn-small" onClick={() => { const v = main.current; if (v) { if (v.paused) v.play().catch(() => {}); else v.pause(); } }}>{t('work.pair.play')}</button>
                    {mode === 'wipe'
                        ? <input type="range" min={0} max={100} value={line} aria-label={t('work.pair.line')} onChange={(e) => setLine(Number(e.target.value))} />
                        : <Seek main={main} />}
                </div>
            )}
        </div>
    );
}
