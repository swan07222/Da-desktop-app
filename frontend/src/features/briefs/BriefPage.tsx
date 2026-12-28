import { useState } from 'react';
import { fmtTimeFull } from '../../shared/lib/format';
import type { PageObject } from '../../shared/lib/types';
import { t } from '../../shared/i18n/i18n';
import { cx, Flash, Ic } from '../../shared/ui/bits';
import { Form, Submit } from '../../shared/ui/form';
import { Shell } from '../shell/Shell';
import { Attachments, briefPath, none, SampleItem, Section, type Files, type Head, type SampleRow } from './parts';
import { sendSample, useSending } from './sample';

type Props = Files & {
    brief: Head & { note: string };
    feedback: { who: string; at: string; text: string }[];
    samples: SampleRow[];
    open: boolean;
    team: string;
    maxUploadMB: number;
    message: string;
    error: string;
};

function SampleForm({ id, maxUploadMB }: { id: string; maxUploadMB: number }) {
    const [note, setNote] = useState('');
    const busy = useSending(id);
    return (
        <form className="br-form" onSubmit={(e) => { e.preventDefault(); void sendSample(id, note.trim(), maxUploadMB).then((ok) => { if (ok) setNote(''); }); }}>
            <div className="br-field">
                <label htmlFor="note">{t('page.brief.noteOptional')}</label>
                <input type="text" id="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder={t('page.brief.approachScheduleEstimateEtc')} />
            </div>
            <div className="br-actions">
                <button type="submit" className="btn btn-primary" disabled={busy} aria-busy={busy}><Ic name="upload" />{t('page.brief.uploadATeamSample')}…</button>
                <small className="br-help">{t('page.brief.videoOrZipUpTo', { maxUploadMB })}</small>
            </div>
        </form>
    );
}

/** One brief (the site's /briefs/:id): read it, comment, send the team's sample */
export default function BriefPage({ brief, docs, videos, results, feedback, samples, open, team, maxUploadMB, message, error }: Props) {
    const base = briefPath(brief.id);
    // a comment that was taken leaves the box empty again, so it is not sent twice
    const [said, setSaid] = useState(0);
    const commented = (page: PageObject | null) => { if ((page?.props as Partial<Props> | undefined)?.message === 'feedback') setSaid((n) => n + 1); };
    return (
        <Shell>
            <main id="main" className="dk-main">
                <p><a className="btn btn-small" href="/briefs">{t('page.brief.allBriefs')}</a></p>
                <header className="dk-head">
                    <div>
                        <h1>{brief.title} <span className={cx('br-pill', open ? 'is-open' : 'is-closed')}>{open ? t('common.open2') : t('common.closed')}</span></h1>
                        <p className="dk-note">
                            {[`${t('common.client2')}${brief.client || none()}`, `${t('page.brief.published')}${fmtTimeFull(brief.publishedAt)}`,
                                brief.feedbackUntil && `${t('common.due')}${brief.feedbackUntil}`, team && `${t('page.brief.myTeam')}${team}`].filter(Boolean).join(' · ')}
                        </p>
                    </div>
                </header>
                <Flash ok={message === 'feedback' ? t('page.brief.commentSubmitted') : ''} err={error} />
                {!open && <p className="nb-todo">{t('page.brief.thisBriefIsClosedOr')}</p>}
                {brief.note && <div className="br-card"><div className="br-note">{brief.note}</div></div>}
                <Attachments base={base} docs={docs} videos={videos} results={results} />
                <Section title={t('page.brief.myComments')} sub={t('page.brief.onlyDispatchSeesAllLeaders')}>
                    {!feedback.length && <p className="br-empty">{t('page.brief.youHaveNotCommentedYet')}</p>}
                    <ul className="br-feedback">
                        {feedback.map((f) => <li key={`${f.at}${f.text}`}><span className="br-who">{f.who}</span><span className="br-wtime">{fmtTimeFull(f.at)}</span><p>{f.text}</p></li>)}
                    </ul>
                    {open && (
                        <Form key={said} className="br-form" action={`${base}/feedback`} after={commented} keep>
                            <div className="br-field">
                                <label htmlFor="text">{t('page.brief.leaveAComment')}</label>
                                <textarea id="text" name="text" maxLength={3000} required placeholder={t('page.brief.yourViewOnScopeDifficulty')} />
                            </div>
                            <div className="br-actions"><Submit className="btn btn-primary">{t('page.brief.submitComment')}</Submit></div>
                        </Form>
                    )}
                </Section>
                <Section title={t('page.brief.teamSample')} sub={t('page.brief.videoOrZipANew')}>
                    {!samples.length && <p className="br-empty">{t('page.brief.youHaveNotUploadedA')}</p>}
                    <ul className="br-samples">{samples.map((s) => <SampleItem key={s.idx} s={s} base={base} />)}</ul>
                    {open && <SampleForm id={brief.id} maxUploadMB={maxUploadMB} />}
                </Section>
            </main>
        </Shell>
    );
}
