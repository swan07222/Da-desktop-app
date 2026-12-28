// What the two briefs pages share (the site's areas/briefs/parts.tsx, with only what a team leader sees)
import { useState, type ReactNode } from 'react';
import { fmtBytes, fmtTimeFull } from '../../shared/lib/format';
import { t } from '../../shared/i18n/i18n';
import { cx, Ic } from '../../shared/ui/bits';
import { PreviewDialog } from '../tasks/PreviewDialog';

type FileRow = { idx: number; name: string; size: number };
export type Files = { docs: FileRow[]; videos: FileRow[]; results: FileRow[] };
export type Head = { id: string; title: string; client: string; publishedAt: string; feedbackUntil: string };
export type SampleRow = {
    idx: number; status: string; at: string; fileName: string; size: number; video: boolean; note: string; reviewNote: string;
    /** replaced by a newer one, its file deleted since */
    gone?: boolean;
};

export const none = () => t('briefs.parts.notFilled');
export const briefPath = (id: string) => `/briefs/${encodeURIComponent(id)}`;

export function Section({ title, sub, children }: { title: string; sub: string; children: ReactNode }) {
    return (
        <section className="br-section">
            <h2 className="br-section-head">{title} <small>{sub}</small></h2>
            <div className="br-section-body">{children}</div>
        </section>
    );
}

function Thumb({ src }: { src: string }) {
    const [bad, setBad] = useState(false);
    return bad ? null : <img src={src} alt="" loading="lazy" onError={() => setBad(true)} />;
}

/** Demo videos: a press plays one here */
export function Videos({ base, videos }: { base: string; videos: FileRow[] }) {
    const [open, setOpen] = useState<FileRow | null>(null);
    if (!videos.length) return null;
    const src = (f: FileRow) => `${base}/file/demoVideos/${f.idx}`;
    return (
        <div className="br-video-list">
            {videos.map((f) => (
                <div className="br-video-row" key={f.idx}>
                    <button type="button" className="br-video" onClick={() => setOpen(f)}>
                        <span className="br-video-shot"><Thumb src={`${base}/thumb/demoVideos/${f.idx}`} /><span className="br-play"><Ic name="play" /></span></span>
                        <span className="br-video-meta"><span className="br-video-name">{f.name}</span><small>{fmtBytes(f.size)}</small></span>
                    </button>
                    <a className="btn btn-small" href={`${src(f)}?dl=1`} download={f.name}>{t('common.download')}</a>
                </div>
            ))}
            {open && <PreviewDialog p={{ src: src(open), title: open.name, note: '' }} onClose={() => setOpen(null)} />}
        </div>
    );
}

/** kind: also said before each name (a list of more than one kind) */
export function FileLinks({ base, kind, list, label }: { base: string; kind: string; list: FileRow[]; label?: string }) {
    return list.map((f) => (
        <li key={`${kind}${f.idx}`}><a href={`${base}/file/${kind}/${f.idx}?dl=1`} download={f.name}>{label && <span className="br-kind">{label} </span>}{f.name}</a><small>{fmtBytes(f.size)}</small></li>
    ));
}

const NONE = () => <p className="br-empty">{t('briefs.parts.none')}</p>;
export function Attachments({ base, docs, videos, results }: Files & { base: string }) {
    const parts: [string, ReactNode][] = [
        [t('briefs.parts.requirementDocuments'), docs.length > 0 && <ul className="br-files"><FileLinks base={base} kind="docs" list={docs} /></ul>],
        [t('briefs.parts.demoVideos'), videos.length > 0 && <Videos base={base} videos={videos} />],
        [t('briefs.parts.exampleResultFiles'), results.length > 0 && <ul className="br-files"><FileLinks base={base} kind="demoResults" list={results} /></ul>]
    ];
    return (
        <Section title={t('briefs.parts.attachments')} sub={t('briefs.parts.requirementsDemoVideosExampleResults')}>
            {parts.map(([name, list]) => <div className="br-field" key={name}><h3 className="br-label">{name}</h3>{list || <NONE />}</div>)}
        </Section>
    );
}

const STATE: Record<string, [string, string]> = {
    selected: ['briefs.parts.selected', 'is-selected'], rejected: ['briefs.parts.notUsed', 'is-rejected'], superseded: ['briefs.parts.superseded', 'is-closed']
};
/** One sample of the team: its file, state, time and notes */
export function SampleItem({ s, base }: { s: SampleRow; base: string }) {
    const [label, tone] = STATE[s.status] || ['briefs.parts.received', 'is-open'];
    return (
        <li>
            <div className="br-sample-head">
                <span className="br-who">{s.fileName}</span>
                <span className={cx('br-pill', tone)}>{t(label)}</span>
                <span className="br-time">{fmtTimeFull(s.at)}</span>
            </div>
            <p className="br-meta">
                {s.gone ? <span>{t('briefs.parts.fileRemoved')}</span> : <a href={`${base}/file/samples/${s.idx}?dl=1`} download={s.fileName}>{t('page.brief.downloadSample')}</a>}
                <span>{fmtBytes(s.size)}</span>
                <span>{s.video ? t('common.video') : 'ZIP'}</span>
            </p>
            {s.note && <p className="br-note">{s.note}</p>}
            {s.reviewNote && <p className="br-meta">{t('page.brief.noteFromDispatch')}{s.reviewNote}</p>}
        </li>
    );
}
