// What the pages of a general project's tasks share (the site's areas/work/parts.tsx, with only what the people who do the work
// see: giving tasks out, reviewing and delivering stay on the site)
import type { ReactNode } from 'react';
import { reload } from '../../app/router';
import { fmtCnyMinor, fmtMinute } from '../../shared/lib/format';
import { t } from '../../shared/i18n/i18n';
import { usePoll } from '../../shared/lib/live';
import { cx, Flash } from '../../shared/ui/bits';
import { Shell } from '../shell/Shell';

export type Head = {
    production: { id: string; title: string; status: string }; word: string; seesPay: boolean; ok: string; error: string;
    /** what this person is in the project; null: they only look */
    may: { manage: boolean; review: boolean; deliver: boolean; work: boolean; staff: boolean } | null;
    /** what they must still read and confirm before their first task here */
    toRead?: { guide: boolean; titles: string[] } | null;
};
type Media = { width?: number; height?: number; fps?: number; seconds?: number; note?: string } | null;
export type FileInfo = { name: string; size: number; media?: Media; pair?: boolean };
export type Row = {
    id: string; code: string; title: string; status: string; round: number; priority: number; difficulty: number; worker: string;
    due: string; late: boolean; /** free, and its date is over: who takes it gets the project's hours */ passed: boolean; asked: string[]; pay: number | null;
};
/** A place a reviewer pointed at: of file number `file`, at a moment and / or a point; image: the name of its drawn picture */
export type Mark = { file: number; t: number | null; x: number | null; y: number | null; text: string; image?: string };
type Review = { round: number; ok: boolean; by: string; at: string; reasons: string[]; note: string; marks: Mark[] };
export type Version = { version: number; by: string; at: string; late: boolean; note: string; body: string; link: string; files: FileInfo[]; warnings: string[]; reviews: Review[] };

export const itemUrl = (id: string) => `/work/items/${encodeURIComponent(id)}`;
export const guideUrl = (production: string) => `/documents?production=${encodeURIComponent(production)}`;
/** What this project calls a task */
export const wordOf = (h: Head) => h.word || t('work.task');

/** A page of the flow: title, a line under it, its buttons, and what the last action did */
export function TaskPage({ head, title, lead, actions, back, top, children }: {
    head: Head; title: ReactNode; lead?: ReactNode; actions?: ReactNode; back?: { href: string; text: string }; top?: ReactNode; children: ReactNode;
}) {
    return (
        <Shell>
            <main id="main" className="dk-main wo-main">
                {top}
                {back && <p className="wo-back"><a href={back.href}>← {back.text}</a></p>}
                <header className="dk-head">
                    <div>
                        <h1>{title}</h1>
                        {lead && <p className="dk-note">{lead}</p>}
                    </div>
                    {actions && <div className="dk-actions">{actions}</div>}
                </header>
                <Flash ok={head.ok ? t(`work.said.${head.ok}`) : ''} err={head.error} />
                {head.production.status !== 'active' && head.may && <p className="wo-state" role="note">{t(`work.projectState.${head.production.status}`)}</p>}
                {head.toRead && (
                    <p className="wo-state is-read" role="note">
                        <b>{t('work.readFirst')}</b> {[head.toRead.guide && t('work.theGuide'), ...head.toRead.titles].filter(Boolean).join(', ')}{' '}
                        <a className="btn btn-primary" href={guideUrl(head.production.id)}>{t('work.readNow')}</a>
                    </p>
                )}
                {children}
            </main>
        </Shell>
    );
}

/** What others did shows by itself. What is being typed stays (fields keep their own text), and nothing happens while another page opens */
export const useFresh = (ms = 30_000) => usePoll(() => reload(), ms);

export const Panel = ({ title, hint, id, children }: { title: ReactNode; hint?: ReactNode; id?: string; children: ReactNode }) => (
    <section className="br-section" id={id}>
        <div className="br-section-head"><h2>{title}</h2>{hint && <small>{hint}</small>}</div>
        <div className="br-section-body">{children}</div>
    </section>
);

export const Status = ({ of }: { of: string }) => <span className={cx('wo-status', `is-${of}`)}>{t(`work.status.${of}`)}</span>;
export const Due = ({ at, late }: { at: string; late?: boolean }) => (at ? <span className={cx('wo-due', late && 'is-late')}>{fmtMinute(at)}{late && ` · ${t('work.late')}`}</span> : <span className="wo-none">—</span>);
/** none: this project pays outside the site, so nothing is missing */
export const Pay = ({ fen, none }: { fen: number | null; none?: boolean }) => (fen === null ? <span className="wo-none">{t(none ? 'work.payBy.none' : 'work.noPrice')}</span> : <b>{fmtCnyMinor(fen)}</b>);
