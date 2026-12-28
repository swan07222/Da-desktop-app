// The files of a task or of a version handed in: one is shown in the page, all can be downloaded. What the app cannot show (PDF,
// 3D models, archives) is downloaded.
import { useEffect, useRef, useState } from 'react';
import { fmtBytes, fmtClock } from '../../shared/lib/format';
import { t } from '../../shared/i18n/i18n';
import { cx, Ic } from '../../shared/ui/bits';
import { MarkImage } from '../../shared/ui/overlay';
import { Pair } from './Pair';
import type { FileInfo, Mark } from './parts';

const KIND: [RegExp, string][] = [
    [/\.(png|jpe?g|webp|gif)$/i, 'image'], [/\.(mp4|webm|mov|m4v)$/i, 'video'], [/\.(mp3|wav|m4a|ogg)$/i, 'audio'], [/\.(txt|md|srt|vtt|csv|json|log)$/i, 'text']
];
/** How a file is shown in the page; '' = only downloaded */
export const shows = (f: FileInfo) => (f.pair ? 'pair' : KIND.find(([re]) => re.test(f.name))?.[1] || '');
const TEXT_MAX = 2_000_000;

function TextView({ url, size }: { url: string; size: number }) {
    const [text, setText] = useState<string | null>(null);
    useEffect(() => {
        let alive = true;
        if (size <= TEXT_MAX) fetch(url).then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status))))).then((x) => { if (alive) setText(x); }, () => { if (alive) setText(''); });
        return () => { alive = false; };
    }, [url, size]);
    if (size > TEXT_MAX) return <p className="br-empty">{t('work.view.tooLong')}</p>;
    return <pre className="wo-text">{text ?? '…'}</pre>;
}

/** The reader's name over a picture or video, so a copy says whose it was */
const Watermark = ({ text }: { text: string }) => (text ? <span className="wo-mark" aria-hidden="true">{Array.from({ length: 12 }, (_, i) => i).map((i) => <b key={i}>{text}</b>)}</span> : null);

const about = (x: FileInfo) => [
    fmtBytes(x.size), x.media?.note, x.media?.width && `${x.media.width}×${x.media.height}`, x.media?.fps && `${Math.round(x.media.fps * 100) / 100} fps`, x.media?.seconds && fmtClock(x.media.seconds)
].filter(Boolean).join(' · ');

/** marks: the comments of its reviews, at a point of a picture or a moment of a video; marksUrl: where their drawn pictures are */
export function Files({ files, base, marks = [], marksUrl = '', watermark = '' }: { files: FileInfo[]; base: string; marks?: Mark[]; marksUrl?: string; watermark?: string }) {
    const [at, setAt] = useState(() => Math.max(0, files.findIndex((x) => shows(x))));
    const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
    const f = files[at];
    const here = marks.map((m, n) => ({ ...m, n: n + 1 })).filter((m) => m.file === at);
    const said = here.filter((m) => m.text || m.image);
    const jump = (s: number) => { const el = media.current; if (el) { el.currentTime = s; el.pause(); } };
    if (!f) return null;
    const kind = shows(f);
    const open = `${base}/${at}?open=1`;
    return (
        <div className="wo-files">
            {kind && (
                <div className={cx('wo-stage', `is-${kind}`)}>
                    {kind === 'image' && <div className="wo-pic"><img src={open} alt={f.name} draggable={false} />{here.map((m) => m.x !== null && <i key={m.n} style={{ left: `${m.x * 100}%`, top: `${(m.y ?? 0) * 100}%` }} title={m.text}>{m.n}</i>)}</div>}
                    {kind === 'video' && <video key={open} ref={media} src={open} controls preload="metadata" />}
                    {kind === 'pair' && <Pair key={open} main={media} url={(side) => `${base}/${at}?side=${side}`} />}
                    {kind === 'audio' && <audio key={open} ref={media} src={open} controls preload="metadata" />}
                    {kind === 'text' && <TextView key={open} url={open} size={f.size} />}
                    <Watermark text={kind === 'audio' || kind === 'text' ? '' : watermark} />
                </div>
            )}
            {said.length > 0 && (
                <ol className="wo-marks">
                    {said.map((m) => (
                        <li key={m.n} value={m.n}>
                            {m.image && marksUrl && <MarkImage src={`${marksUrl}/${m.image}`} alt={m.text || t('work.view.drawnMark')}><img src={`${marksUrl}/${m.image}`} alt={m.text || t('work.view.drawnMark')} loading="lazy" /></MarkImage>}
                            {m.t !== null && <button type="button" className="btn btn-small" onClick={() => jump(m.t!)}>{fmtClock(m.t)}</button>} {m.text}
                        </li>
                    ))}
                </ol>
            )}
            <ul className="wo-list">
                {files.map((x, i) => (
                    <li key={`${i}:${x.name}`} className={cx(i === at && files.length > 1 && 'is-on')}>
                        <Ic name="file" /><span className="wo-sent-name">{x.name}</span><small>{about(x)}</small>
                        {shows(x) && i !== at && <button type="button" className="btn btn-small" onClick={() => setAt(i)}>{t('work.view.show')}</button>}
                        <a className="btn btn-small" href={`${base}/${i}`} download={x.name}>{t('work.view.download')}</a>
                    </li>
                ))}
            </ul>
        </div>
    );
}
