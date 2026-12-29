// What to know about a project before working on it (the site's /documents?production=): the guide the admins wrote, how its tasks go,
// its documents, and the confirmation that one has read them, which the first task waits for. Writing them stays on the site.
import type { ReactNode } from 'react';
import { openOutside } from '../../app/router';
import { fmtBytes, fmtCnyMinor, fmtMinute } from '../../shared/lib/format';
import { t } from '../../shared/i18n/i18n';
import { cx, Flash, Ic } from '../../shared/ui/bits';
import { Form, Submit } from '../../shared/ui/form';
import { Shell } from '../shell/Shell';
import { MarkedText } from './MarkedText';

type Version = { version: number; name: string; size: number; note: string; at: string };
type Doc = {
    id: string; title: string; kind: string; mustRead: boolean; readAt: string; versions: Version[];
    /** for admins, who follow it and are not asked themselves */
    follow: object | null;
};
type Terms = { take: string; rounds: number; workHours: number | null; fileTypes: string[]; pay: string; rate: number | null };
type Props = {
    production: { id: string; title: string }; error: string; ok: string; docs: Doc[];
    /** a general project's rules in short; none for a white-model one or a draft */
    terms: Terms | null;
    about: { type: string; startOn: string; dueOn: string };
    /** a white-model project without a guide of its own: the site's built-in one, a long page with pictures */
    whiteModel: boolean;
    /** the guide asks everyone to confirm it: whether this person has */
    guideAsks?: { read: boolean; asked: boolean } | null;
    guide: { text: string; at: string; tutorials: string[] };
    videos: { id: string; title: string }[]; news: { id: string; title: string; at: string; files: number }[];
};
const KINDS = ['rules', 'source', 'example', 'avoid', 'tool', 'other'];

const Read = () => <span className="br-pill is-open">{t('page.documents.youRead')}</span>;

const Section = ({ title, children }: { title: string; children: ReactNode }) => <section className="br-card dc-part"><h2>{title}</h2>{children}</section>;

const termLines = (x: Terms) => [
    `${t(`work.terms.take.${x.take}`)}${x.workHours ? ` · ${t('work.terms.hours', { n: x.workHours })}` : ''}`,
    x.fileTypes.length > 0 && t('work.terms.files', { types: x.fileTypes.join(', ') }),
    t(`work.terms.rounds${x.rounds}`),
    `${t(`work.payBy.${x.pay}`)}${x.rate !== null ? ` · ${fmtCnyMinor(x.rate)}` : ''}`
].filter((line): line is string => Boolean(line));

/** The newest version of a document (older ones behind a fold), and the button that says it was read */
function Document({ d }: { d: Doc }) {
    const [now, ...older] = d.versions;
    const base = `/documents/${encodeURIComponent(d.id)}`;
    return (
        <li id={d.id}>
            <div className="dc-head">
                <div className="dc-doc">
                    <h3>{d.title}</h3>
                    <p className="br-meta">
                        <span>{now.name}</span><span>{fmtBytes(now.size)}</span><span>{t('page.documents.version', { n: now.version })}</span><span>{fmtMinute(now.at)}</span>
                        {d.mustRead && (d.readAt ? <Read /> : !d.follow && <span className="br-pill is-new">{t('page.documents.toRead')}</span>)}
                    </p>
                    {now.note && <p className="br-meta">{t('page.documents.changed')} {now.note}</p>}
                </div>
                <div className="br-actions">
                    <a className="btn" href={`${base}/file?v=${now.version}`} download={now.name}><Ic name="download" />{t('page.documents.download')}</a>
                    {d.mustRead && !d.readAt && !d.follow && (
                        <Form action={`${base}/read`} keep>
                            <input type="hidden" name="version" value={now.version} />
                            <Submit className="btn btn-primary">{t('page.documents.confirmRead')}</Submit>
                        </Form>
                    )}
                </div>
            </div>
            {older.length > 0 && (
                <details>
                    <summary>{t('page.documents.older', { n: older.length })}</summary>
                    <ul className="dc-older">
                        {older.map((v) => <li key={v.version}><a href={`${base}/file?v=${v.version}`} download={v.name}>{t('page.documents.version', { n: v.version })} · {v.name}</a> · {fmtBytes(v.size)} · {fmtMinute(v.at)}{v.note && ` · ${v.note}`}</li>)}
                    </ul>
                </details>
            )}
        </li>
    );
}

export default function GuidePage({ production, error, ok, docs, terms, about, whiteModel, guide, guideAsks, videos, news }: Props) {
    const picked = videos.filter((v) => guide.tutorials.includes(v.id));
    const facts = [about.type, about.startOn && t('page.documents.startOn', { day: about.startOn }), about.dueOn && t('page.documents.dueOn', { day: about.dueOn })].filter(Boolean);
    const kinds = KINDS.map((kind) => ({ kind, list: docs.filter((d) => d.kind === kind && d.versions.length) })).filter((k) => k.list.length);
    const nothing = !guide.text && !whiteModel && !docs.length;
    return (
        <Shell>
            <main id="main" className={cx('dk-main', 'dc-page')}>
                <header className="dk-head">
                    <div>
                        <h1>{t('page.documents.title')} · {production.title}</h1>
                        {facts.length > 0 && <p className="dk-note">{facts.join(' · ')}</p>}
                        <p className="dk-note">{t('page.documents.lead')}</p>
                    </div>
                </header>
                <Flash ok={ok === 'read' ? t('page.documents.said.read') : ''} err={error} />
                {nothing && <p className="br-card br-empty">{t('page.documents.notWritten')}</p>}
                {(guide.text || whiteModel || picked.length > 0) && (
                    <Section title={t('page.documents.guide')}>
                        {guide.text && <MarkedText text={guide.text} />}
                        {whiteModel && <p><button type="button" className="btn" onClick={() => openOutside(`/documents?production=${encodeURIComponent(production.id)}`)}><Ic name="link" />{t('page.documents.fullGuide')}</button></p>}
                        {picked.length > 0 && <><h3>{t('page.documents.tutorials')}</h3><ul>{picked.map((v) => <li key={v.id}><a href={`/tutorials#${encodeURIComponent(v.id)}`}>{v.title}</a></li>)}</ul></>}
                        {guideAsks?.read && <p><Read /></p>}
                        {guideAsks?.asked && !guideAsks.read && (
                            <Form action="/documents/guide/read" keep>
                                <input type="hidden" name="production" value={production.id} /><input type="hidden" name="at" value={guide.at} />
                                <Submit className="btn btn-primary">{t('page.documents.confirmGuide')}</Submit>
                            </Form>
                        )}
                    </Section>
                )}
                {terms && <Section title={t('page.documents.howWorks')}><ul>{termLines(terms).map((line) => <li key={line}>{line}</li>)}</ul></Section>}
                {kinds.map((k) => (
                    <Section key={k.kind} title={t(`page.documents.kind.${k.kind}`)}><ul className="dc-list">{k.list.map((d) => <Document key={d.id} d={d} />)}</ul></Section>
                ))}
                {news.length > 0 && (
                    <Section title={t('page.documents.news')}>
                        <ul>{news.map((n) => <li key={n.id}><a href={`/notices#n-${n.id}`}>{n.title}</a> · {fmtMinute(n.at)}{n.files > 0 && ` · ${t('page.documents.withFiles', { n: n.files })}`}</li>)}</ul>
                    </Section>
                )}
            </main>
        </Shell>
    );
}
