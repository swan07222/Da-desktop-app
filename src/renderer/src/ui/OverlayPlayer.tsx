import { useEffect, useRef, useState } from 'react';
import { t } from '../core/i18n';
import { cx } from './bits';

const fmt = (sec: number) => {
    const s = Number.isFinite(sec) && sec > 0 ? sec : 0;
    const m = Math.floor(s / 60);
    return `${m}:${(s - m * 60).toFixed(2).padStart(5, '0')}`;
};

type OverlaySources = { base: string; top: string };

type Props = {
    /** the original underneath; with `load` it may be left out (then the one `load` finds is used) */
    base?: string;
    /** the white model on top */
    top?: string;
    /** finds the videos on the first action, so opening a page does not unpack every submission ('' when one is missing) */
    load?: () => Promise<OverlaySources>;
};

/**
 * The original with the white model on top of it, played together; the slider sets how much of the white model is seen.
 * The white model follows the original: put right when it is more than 0.08 s off while playing. Steps are frames at 25 fps.
 */
export function OverlayPlayer({ base = '', top = '', load }: Props) {
    const below = useRef<HTMLVideoElement>(null);
    const above = useRef<HTMLVideoElement>(null);
    const [src, setSrc] = useState(base);
    const [topSrc, setTopSrc] = useState(top);
    const [msg, setMsg] = useState('');
    const [playing, setPlaying] = useState(false);
    const [time, setTime] = useState(0);
    const [dur, setDur] = useState(0);
    const [mix, setMix] = useState(50);
    const loading = useRef<Promise<string> | null>(null);
    const dragging = useRef(false);

    useEffect(() => {
        const both = [below.current, above.current];
        return () => both.forEach((v) => { if (v) { v.pause(); v.removeAttribute('src'); v.load(); } });
    }, []);

    const sync = (force: boolean) => {
        const y = above.current!;
        const x = below.current!;
        if (!topSrc || !y.readyState) return;
        if (force || Math.abs(y.currentTime - x.currentTime) > 0.08) y.currentTime = Math.max(0, Math.min(x.currentTime, (y.duration || Infinity) - 0.01));
    };
    const follow = () => { if (topSrc) void above.current!.play().catch(() => { /* not loaded yet */ }); };

    /** Once. Answers with the address of the original. */
    const ensure = () => {
        if (!load) return Promise.resolve(src);
        if (loading.current) return loading.current;
        setMsg(t('ui.OverlayPlayer.loadingTheSubmission'));
        loading.current = load().then((found) => {
            const at = base || found.base;
            if (!base && found.base) { setSrc(at); below.current!.src = at; }
            if (found.top) setTopSrc(found.top);
            setMsg(found.top ? '' : t('ui.OverlayPlayer.noWhiteModelInSubmission'));
            return at;
        }).catch(() => {
            loading.current = null; // pressing play again tries again
            setMsg(t('ui.OverlayPlayer.couldntReadTheSubmission'));
            return base;
        });
        return loading.current;
    };
    const withMedia = (fn: (v: HTMLVideoElement) => void) => {
        const p = ensure();
        if (src) fn(below.current!); else void p.then((at) => { if (at && below.current) fn(below.current); });
    };
    const toggle = () => withMedia((v) => { if (v.paused) void v.play().catch(() => {}); else v.pause(); });
    const step = (d: number) => withMedia((v) => { v.pause(); v.currentTime = Math.max(0, Math.min(v.duration || 0, v.currentTime + d / 25)); });
    const setOpacity = (n: number) => { void ensure(); setMix(n); };

    return (
        <div className={cx('ovl', topSrc && 'has-top')}>
            {/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: the Play button in the bar below does the same with the keyboard */}
            <div className="ovl-stage" title={t('ui.OverlayPlayer.clickToPlayPause')} onClick={toggle}>
                <video ref={below} className="ovl-base" preload="metadata" playsInline src={src || undefined}
                    onPlay={() => { void ensure(); setPlaying(true); if (topSrc) { sync(true); follow(); } }}
                    onPause={() => { setPlaying(false); if (topSrc) { above.current!.pause(); sync(true); } }}
                    onEnded={() => above.current!.pause()} onSeeked={() => sync(true)}
                    onRateChange={(e) => { above.current!.playbackRate = e.currentTarget.playbackRate; }}
                    onLoadedMetadata={(e) => { setDur(e.currentTarget.duration || 0); setTime(e.currentTarget.currentTime); }}
                    onTimeUpdate={(e) => { if (!dragging.current) setTime(e.currentTarget.currentTime); if (!e.currentTarget.paused) sync(false); }} />
                <video ref={above} className="ovl-top" preload="auto" playsInline muted hidden={!topSrc} src={topSrc || undefined} style={{ opacity: mix / 100 }}
                    onLoadedMetadata={() => { sync(true); above.current!.playbackRate = below.current!.playbackRate; if (!below.current!.paused) follow(); }}
                    onError={() => { if (!topSrc) return; setTopSrc(''); setMsg(t('ui.OverlayPlayer.noWhiteModelPlayingOriginal')); }} />
                <p className="ovl-msg" hidden={!msg}>{msg}</p>
            </div>
            <div className="ovl-bar">
                {/* the label says what a press does; aria-pressed on top of a changing label read as "Pause, pressed" */}
                <button type="button" className="btn btn-small ovl-play" onClick={toggle}>{playing ? t('common.pause') : t('common.play')}</button>
                <button type="button" className="btn btn-small btn-icon" title={t('common.previousFrame')} aria-label={t('common.previousFrame')} onClick={() => step(-1)}>‹</button>
                <button type="button" className="btn btn-small btn-icon" title={t('common.nextFrame')} aria-label={t('common.nextFrame')} onClick={() => step(1)}>›</button>
                <input className="ovl-seek" type="range" min="0" max={dur} step="0.01" value={time} aria-label={t('common.position')}
                    onChange={(e) => { const at = Number(e.target.value); dragging.current = true; setTime(at); withMedia((v) => { v.currentTime = at; }); }}
                    onPointerUp={() => { dragging.current = false; }} onKeyUp={() => { dragging.current = false; }} onBlur={() => { dragging.current = false; }} />
                <span className="ovl-time">{fmt(time)}{dur > 0 && ` / ${fmt(dur)}`}</span>
            </div>
            <div className="ovl-bar ovl-mixbar">
                <span className="ovl-lbl">{t('ui.OverlayPlayer.whiteModel')}</span>
                <input className="ovl-mix" type="range" min="0" max="100" step="1" value={mix} aria-label={t('ui.OverlayPlayer.whiteModelOpacity')} onChange={(e) => setOpacity(Number(e.target.value))} />
                <span className="ovl-mix-val">{mix}%</span>
                {([[0, t('common.original')], [50, t('ui.OverlayPlayer.overlay')], [100, t('common.whiteModel')]] as const).map(([n, text]) => (
                    <button key={n} type="button" className={cx('btn btn-small ovl-preset', mix === n && 'is-on')} onClick={() => setOpacity(n)}>{text}</button>
                ))}
            </div>
        </div>
    );
}
