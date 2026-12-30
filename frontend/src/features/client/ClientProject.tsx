// One task package of a client (the site's /client/projects/<id>): its delivery to download, the shots to watch, and the answer to
// it, signing off or asking for changes
import { useEffect, useRef, useState } from 'react';
import { useDraft } from '../../shared/lib/formDraft';
import { fmtBytes, fmtDay, fmtMinute } from '../../shared/lib/format';
import { t } from '../../shared/i18n/i18n';
import type { PageObject } from '../../shared/lib/types';
import { cx, Ic } from '../../shared/ui/bits';
import { Form, Submit } from '../../shared/ui/form';
import { toast } from '../../shared/ui/overlay';
import { ChangeRequest } from './ChangeRequest';
import { ShotPlayer, shotUrl } from './ShotPlayer';
import { countsText, DeliveryChanges, DeliveryState, signedOffText, versionLabel } from './status';
import type { Feedback, Project, Remark, Shot } from './types';

const SAID: Record<string, [text: string, bad: boolean]> = {
    approved: ['delivery.ClientProject.deliverySignedOffThankYou', false], changes: ['delivery.ClientProject.yourChangeRequestWasSent', false],
    'no-delivery': ['delivery.ClientProject.theDeliveryPackageIsNot', true], 'delivery-changed': ['delivery.ClientProject.theDeliveryPackageHasChanged', true],
    'changes-asked': ['delivery.ClientProject.changesWereAskedMeanwhile', true], 'already-approved': ['delivery.ClientProject.thisDeliveryVersionHasAlready', true],
    'own-work': ['delivery.ClientProject.ownWork', true], archived: ['delivery.ClientProject.projectArchived', true]
};
/** What the last answer did: said on the page, and in a toast right after it */
const said = (ok: string) => (Object.hasOwn(SAID, ok) ? { text: t(SAID[ok][0]), bad: SAID[ok][1] } : null);

const GONE = { auto: 'delivery.ClientProject.filesDeletedAuto', you: 'delivery.ClientProject.youSignedOffThisDelivery', signed: 'delivery.ClientProject.filesDeletedSignedOff', team: 'delivery.ClientProject.filesDeletedByTeam' };
/** Why there is no download right now */
const noDownload = (p: Project) => t(p.filesGone ? GONE[p.filesGone] : p.stale ? 'delivery.ClientProject.theTeamIsUpdatingThe'
    : p.stage === 'ready' ? 'delivery.ClientProject.allShotsApprovedPackaging' : 'delivery.ClientProject.theDownloadAppearsHereAfter');

function Delivery({ p, canDecide }: { p: Project; canDecide: boolean }) {
    const d = p.delivery;
    const base = `/client/projects/${encodeURIComponent(p.id)}/delivery`;
    const file = (to: string, text: string) => <a className="btn" href={to} download=""><Ic name="download" />{text}</a>;
    return (
        <section className="ac-card cl-current-delivery">
            <h2>{t('delivery.ClientProject.delivery')}</h2>
            <p><DeliveryState stage={p.stage} partial={p.signedPartial} /></p>
            {!d && <p className="dk-note">{noDownload(p)}</p>}
            {d && (
                <>
                    <p>{t('delivery.ClientProject.version')} <code title={d.version}>{versionLabel(d)}</code> · {fmtBytes(d.size)} · {t('delivery.ClientProject.released')} <time dateTime={d.at}>{fmtMinute(d.at)}</time>{d.partial && t('delivery.ClientProject.partial')}</p>
                    {d.updating ? <p className="dk-note" role="status">{t('delivery.ClientProject.updatingNote')}</p>
                        : p.decision === 'changes' ? <p className="dk-note">{t('delivery.ClientProject.ourTeamReceivedYourChanges')}</p>
                            : canDecide && <p className="dk-note">{t('delivery.ClientProject.reviewTheDeliveryThenSign')}</p>}
                    {canDecide && p.autoSignoffAt && <p className="dk-note">{t('delivery.ClientProject.autoSignoffNote', { date: fmtMinute(p.autoSignoffAt) })}</p>}
                    <DeliveryChanges changes={d.changes} />
                    <div className="dk-actions">
                        {(canDecide || p.shots.some((s) => s.preview)) && <a className={cx('btn', canDecide && 'btn-primary')} href="#released-shots" onClick={(e) => { e.preventDefault(); document.getElementById('released-shots')?.scrollIntoView(); }}>{t(canDecide ? 'delivery.ClientProject.reviewDelivery' : 'delivery.ClientProject.reviewShotPreviews')}</a>}
                        {!d.removedAt && file(base, t('delivery.ClientProject.downloadDelivery'))}
                        {!d.removedAt && d.unfinished !== null && file(`${base}/unfinished`, t('delivery.ClientProject.unfinishedShotsSource', { unfinished: d.unfinished }))}
                        {!d.removedAt && d.abandoned && file(`${base}/abandoned`, t('delivery.ClientProject.shotsWeCouldNotFinish', { abandonedCount: d.abandoned.length }))}
                    </div>
                    {d.removedAt ? <p className="dk-note">{t('delivery.ClientProject.packageRemoved')}</p>
                        : p.filesDeleteAt ? <p className="flash bad" role="alert">{t('delivery.ClientProject.filesDeleteAt', { date: fmtMinute(p.filesDeleteAt) })}</p>
                            : d.keepUntil && <p className="dk-note">{t('delivery.ClientProject.keptUntil', { date: fmtDay(d.keepUntil) })}</p>}
                    {d.abandoned && <p className="dk-note">{t('delivery.ClientProject.theseShotsCouldNotBe')}{d.abandoned.join(', ')}</p>}
                </>
            )}
        </section>
    );
}

const STATE: Record<Shot['state'], [tone: string, text: string]> = {
    'not-started': ['', 'delivery.ClientProject.notStarted'], progress: ['', 'common.inProgress'], review: ['is-blue', 'common.inReview'], approved: ['is-ink', 'common.approved2'], abandoned: ['is-red', 'delivery.ClientProject.couldNotBeFinished']
};
function ShotRow({ p, s, playing, play }: { p: Project; s: Shot; playing: boolean; play: () => void }) {
    return (
        <div className="ml-row cl-shot">
            <span className="cl-thumb">{s.thumb && <img src={`${shotUrl(p.id, s.id)}/thumb`} alt="" loading="lazy" />}</span>
            <span><b>{s.code}</b></span><span title={s.file}>{s.file}</span>
            <span>{s.deadline ? fmtDay(s.deadline) : '—'}</span>
            <span className="cl-shot-end">
                <span className={cx('cl-state', STATE[s.state][0])}>{t(STATE[s.state][1])}</span>
                {p.delivery && s.preview && <button type="button" className="btn btn-small" aria-pressed={playing} aria-label={`${t('delivery.ClientProject.playReleasedShot')} ${s.code}`} onClick={play}>{t(playing ? 'delivery.ClientProject.playing' : 'delivery.ClientProject.play')}</button>}
            </span>
        </div>
    );
}

function History({ list }: { list: Project['history'] }) {
    if (!list.length) return null;
    return (
        <section className="ac-card">
            <h2>{t('delivery.ClientProject.signOffHistory')}</h2>
            <ol className="cl-history">
                {list.map((h, i) => (
                    <li key={`${h.at}${i}`}>
                        <span className={cx('cl-state', h.status === 'approved' && 'is-ink')}>{h.status === 'approved' ? (h.partial ? signedOffText(h.partial) : t('delivery.ClientProject.signedOff')) : t('delivery.ClientProject.changesRequested')}</span>
                        <time>{fmtMinute(h.at)}</time>{h.version && <small title={h.version}>{t('delivery.ClientProject.version')} {h.versionNo ? `#${h.versionNo}` : h.version}</small>}{h.by && <small>{h.by}</small>}
                        {h.auto && <p>{t('delivery.ClientProject.autoSignedOffNote')}</p>}
                        {h.note && <p>{h.note}</p>}
                        {h.reply && <p className="cl-reply"><b>{t('delivery.ClientProject.ourReply')}</b> {h.reply.note} <time>{fmtMinute(h.reply.at)}</time></p>}
                    </li>
                ))}
            </ol>
        </section>
    );
}

const NOTHING = { shotId: '', seconds: '' };

export function ClientProject({ p, ok, feedback }: { p: Project; ok: string; feedback: Feedback | null }) {
    const d = p.delivery;
    const canDecide = p.canAct && Boolean(d) && p.decision !== 'approved';
    const [open, setOpen] = useState(Boolean(feedback));
    const [now, setNow] = useState(feedback ? { shotId: feedback.shotId, seconds: feedback.seconds } : NOTHING);
    const note = useRef<HTMLTextAreaElement>(null);
    // a new form after each request that went through: nothing typed stays in it
    const [round, setRound] = useState(0);
    // remarks noted down while watching, kept while other pages are opened
    const [remarks, setRemarks, clearRemarks] = useDraft<Remark[]>(`remarks:${p.id}:${d?.version || ''}`, []);
    // one the site refused comes back in the fields: not in the list as well
    // biome-ignore lint/correctness/useExhaustiveDependencies: once for each refusal
    useEffect(() => {
        if (!feedback) return;
        setOpen(true);
        setNow({ shotId: feedback.shotId, seconds: feedback.seconds });
        setRemarks((list) => list.filter((r) => !(r.note === feedback.note && r.shotId === feedback.shotId)));
    }, [feedback]);
    // a remark being written, not added to the list yet
    const [typed, setTyped] = useState(false);
    const unsent = remarks.length + (typed ? 1 : 0);
    const previews = d ? p.shots.filter((s) => s.preview) : [];
    const [chosen, setChosen] = useState('');
    const shown = previews.find((s) => s.id === chosen) || previews[0];
    function choose(s: Shot, start = false) {
        setChosen(s.id);
        // the new clip is in the player after this render
        setTimeout(() => {
            const player = document.getElementById('cl-player');
            player?.scrollIntoView({ block: 'nearest' });
            if (start) void player?.querySelector('video')?.play().catch(() => { /* a press on the player starts it */ });
        });
    }
    const partial = d?.partial ? { done: d.shots || p.approved, total: d.of || p.total } : null;
    // signing off drops the remarks collected and not sent: said before it is done
    const signOffAsk = [partial ? t('delivery.ClientProject.signOffPartialConfirm', partial) : t('delivery.ClientProject.signOffConfirm'), unsent > 0 && t('delivery.ClientProject.signOffDropsRemarks', { n: unsent })].filter(Boolean).join('\n\n');

    // the page keeps its place after an answer, with the message at the top out of sight: also said in a toast
    function after(page: PageObject | null) {
        const told = said(String(page?.props.ok || ''));
        if (!told) return; // refused fields are shown in the form
        if (told.bad) { toast.error(told.text); return; }
        toast(told.text);
        setOpen(false);
        setNow(NOTHING);
        clearRemarks();
        setTyped(false);
        setRound((n) => n + 1);
    }
    function takeTime(s: Shot, seconds: number, region?: string) {
        if (!s.released) return;
        const at = s.duration ? Math.min(seconds, s.duration) : seconds;
        setNow({ shotId: s.id, seconds: String(Math.floor(at * 1000) / 1000) });
        setOpen(true);
        setTimeout(() => {
            const field = note.current;
            if (!field) return;
            if (region) {
                const next = `${field.value ? `${field.value}\n` : ''}[${s.code} · ${at.toFixed(3)}s · ${region}] `;
                if (next.length <= field.maxLength) field.value = next; else toast.error(t('delivery.ClientProject.noteTooLong'));
                setTyped(Boolean(field.value.trim()));
            }
            field.focus();
        });
    }
    const told = said(ok);
    return (
        <>
            <p className="cl-back"><a href="/client">← {t('delivery.ClientProject.myProjects')}</a></p>
            <header className="dk-head">
                <div>
                    <h1>{p.title}</h1>
                    {p.productionTitle && <p className="dk-note">{t('delivery.ClientProject.project')}{p.productionTitle}</p>}
                    <p className="dk-note">{t('common.nShots', { n: p.total })} · {countsText(p)}{p.deadline && ` · ${t('common.due')}${fmtDay(p.deadline)}`}</p>
                </div>
            </header>
            {told && <div className={told.bad ? 'flash bad' : 'au-ok'} role={told.bad ? 'alert' : 'status'}>{told.text}</div>}
            {p.archived && ok !== 'archived' && Boolean(d) && p.decision !== 'approved' && <p className="flash" role="status">{t('delivery.ClientProject.projectArchived')}</p>}
            <Delivery p={p} canDecide={canDecide} />
            <section className="ac-card">
                <h2>{t('delivery.ClientProject.progress')}</h2>
                <div className="st-bar cl-big" role="progressbar" aria-label={t('delivery.ClientProject.approvalProgress')} aria-valuenow={p.pct}><span className="st-bar-track"><span style={{ width: `${p.pct}%` }} /></span><em>{p.pct}%</em></div>
            </section>
            <History list={p.history} />
            <section className="st-sec" id="released-shots">
                <h2 className="st-h2">{t('common.shots')}</h2>
                {shown && <ShotPlayer key={shown.id} p={p} list={previews} s={shown} choose={choose} takeTime={canDecide && p.shots.some((s) => s.released) ? takeTime : null} />}
                <div className="ml-log">
                    <div className="ml-row cl-shot cl-shot-head" aria-hidden="true"><span /><span>{t('delivery.ClientProject.shot')}</span><span>{t('common.file')}</span><span>{t('delivery.ClientProject.due')}</span><span>{t('common.status')}</span></div>
                    {p.shots.map((s) => <ShotRow key={s.id} p={p} s={s} playing={chosen === s.id} play={() => choose(s, true)} />)}
                </div>
            </section>
            {/* stays at the bottom of the window while the shots above are looked through */}
            {canDecide && d && (
                <section className="ac-card cl-decisions" id="delivery-decision">
                    <h2>{t('delivery.ClientProject.deliveryDecision')} · <code title={d.version}>{versionLabel(d)}</code></h2>
                    <div className="cl-decision-actions">
                        {!d.updating && (
                            <Form action={`/client/projects/${encodeURIComponent(p.id)}/decision`} keep after={after} confirm={signOffAsk} danger={unsent > 0}>
                                <input type="hidden" name="deliveryVersion" value={d.version} /><input type="hidden" name="seen" value={p.decisionKey} />
                                <Submit className="btn btn-primary" name="status" value="approved">{partial ? t('delivery.ClientProject.signOffPartial', partial) : t('delivery.ClientProject.signOffDelivery')}</Submit>
                            </Form>
                        )}
                        <details className="cl-change-request" open={open} onToggle={(e) => { setOpen(e.currentTarget.open); if (e.currentTarget.open) e.currentTarget.scrollIntoView?.({ block: 'nearest' }); }} onInput={() => setTyped(Boolean(note.current?.value.trim()))}>
                            <summary className="btn">{t('delivery.ClientProject.requestChanges')}{remarks.length > 0 && ` (${remarks.length})`}</summary>
                            {/* also new once a refusal is gone: it must not keep the words that came back with it */}
                            <ChangeRequest key={`${round}${feedback ? 'f' : ''}`} p={p} feedback={feedback} now={now} setNow={setNow} note={note} after={after} remarks={remarks} setRemarks={(v) => { setRemarks(v); setTyped(false); }} />
                        </details>
                    </div>
                </section>
            )}
        </>
    );
}
