import { useRef, useState } from 'react';
import { t } from '../../shared/i18n/i18n';
import type { Project, Shot } from './types';

const REGIONS = ['topLeft', 'topCenter', 'topRight', 'middleLeft', 'center', 'middleRight', 'bottomLeft', 'bottomCenter', 'bottomRight'] as const;
export const shotUrl = (project: string, shot: string) => `/client/projects/${encodeURIComponent(project)}/shots/${encodeURIComponent(shot)}`;

/**
 * One player for the whole delivery, above the shot list: a row's Play button (or Previous / Next) chooses what it shows.
 * takeTime: a remark about this moment (and this part of the picture); null when nothing can be asked for
 */
export function ShotPlayer({ p, list, s, choose, takeTime }: { p: Project; list: Shot[]; s: Shot; choose: (s: Shot, start?: boolean) => void; takeTime: ((s: Shot, at: number, region?: string) => void) | null }) {
    const video = useRef<HTMLVideoElement>(null);
    const [mark, setMark] = useState(false);
    const [ready, setReady] = useState(false);
    const at = list.indexOf(s);
    const base = shotUrl(p.id, s.id);
    const now = () => video.current?.currentTime ?? 0;
    return (
        <div className="cl-shot-preview" id="cl-player">
            <div className="cl-player-head">
                <b>{s.code}</b> <span title={s.file}>{s.file}</span>
                <span className="cl-player-nav">
                    <button type="button" className="btn btn-small" disabled={at <= 0} onClick={() => choose(list[at - 1], true)}>{t('delivery.ClientProject.previousShot')}</button>
                    <span>{at + 1} / {list.length}</span>
                    <button type="button" className="btn btn-small" disabled={at >= list.length - 1} onClick={() => choose(list[at + 1], true)}>{t('delivery.ClientProject.nextShot')}</button>
                </span>
            </div>
            <div className="cl-frame" style={ready && video.current?.videoHeight ? { width: `min(100%, 48rem, ${65 * video.current.videoWidth / video.current.videoHeight}vh)` } : undefined}>
                {/* biome-ignore lint/a11y/useMediaCaption: the shots have no speech */}
                <video ref={video} controls={!mark} onLoadedData={() => setReady(true)} onEmptied={() => { setReady(false); setMark(false); }} playsInline preload="none" poster={s.thumb ? `${base}/thumb` : undefined}
                    src={`${base}/preview?version=${encodeURIComponent(p.delivery!.version)}`} />
                {takeTime && mark && (
                    <div className="cl-regions">
                        {REGIONS.map((k) => t(`delivery.ClientProject.region.${k}`)).map((region) => <button key={region} type="button" onClick={() => { setMark(false); takeTime(s, now(), region); }}>{region}</button>)}
                    </div>
                )}
            </div>
            {takeTime && (
                <div className="cl-player-acts">
                    {ready && <button type="button" className="btn btn-small" aria-pressed={mark} onClick={() => { video.current?.pause(); setMark(!mark); }}>{t('delivery.ClientProject.markArea')}</button>}
                    <button type="button" className="btn btn-small" onClick={() => takeTime(s, now())}>{t('delivery.ClientProject.useCurrentPlaybackTime')}</button>
                </div>
            )}
        </div>
    );
}
