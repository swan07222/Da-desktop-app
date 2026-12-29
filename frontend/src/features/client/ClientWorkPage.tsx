// A client's page of a general project (the site's /client/work): how far it is, what was delivered, their answer to it, and the
// files they send
import { fmtDay, fmtMinute } from '../../shared/lib/format';
import { t } from '../../shared/i18n/i18n';
import { Ic } from '../../shared/ui/bits';
import { Form, Submit } from '../../shared/ui/form';
import { Pager } from '../../shared/ui/Pager';
import { Files } from '../work/Files';
import { type FileInfo, type Head, Panel, TaskPage, useFresh, wordOf } from '../work/parts';
import { UploadBox } from '../work/UploadBox';
import { clearFiles, useUploads } from '../work/uploads';

type One = { id: string; code: string; title: string; version: number; body: string; link: string; files: FileInfo[]; filesRemovedAt: string; /** changes asked for so far */ asked: number; deliveredAt: string; /** counts as accepted from then on with no answer (ISO); '' or missing: not known */ acceptAt?: string };
type Props = Head & {
    counts: { total: number; done: number; delivered: number; accepted: number } | null; dueOn: string; /** may answer (an admin only looks) */ decides: boolean;
    /** how often changes can be asked for; after how many days no answer counts as accepted */ limit: number | null; days: number | null;
    page: number; pages: number; delivered: One[]; accepted: One[]; /** when this page was made: "Accept all" leaves what was delivered after it */ now: string;
    deliveries: { id: string; n: number; at: string; tasks: number }[];
    /** they asked for changes, the new version is not delivered yet (an older site does not say) */ changing?: { id: string; code: string; title: string; note: string; at: string }[];
};
const SIZE = 50;

function Result({ x }: { x: One }) {
    if (x.filesRemovedAt) return <p className="wo-state">{t('work.filesRemoved', { date: fmtDay(x.filesRemovedAt) })}</p>;
    return (
        <>
            {x.body && <pre className="wo-text">{x.body}</pre>}
            {x.link && <p><a href={x.link}>{x.link}</a></p>}
            <Files files={x.files} base={`/client/work/${encodeURIComponent(x.id)}/file`} />
        </>
    );
}

function SendFiles({ id }: { id: string }) {
    const into = `client:${id}`;
    const up = useUploads(into);
    return (
        <>
            <UploadBox into={into} sent={up.sent} />
            <Form action="/client/work/files" keep className="br-actions wo-gap" saved={() => clearFiles(into)}>
                <input type="hidden" name="production" value={id} />{up.ids.map((x) => <input key={x} type="hidden" name="uploads" value={x} />)}
                <Submit className="btn btn-primary" disabled={!up.ids.length || up.busy || up.failed}>{t('page.client-work.sendGo')}</Submit>
            </Form>
        </>
    );
}

function Answer({ p, x }: { p: Props; x: One }) {
    const url = `/client/work/${encodeURIComponent(x.id)}/decide`;
    // the version they have seen: a newer one is not answered by this
    const fields = (decision: string) => <><input type="hidden" name="production" value={p.production.id} /><input type="hidden" name="version" value={x.version} /><input type="hidden" name="decision" value={decision} /></>;
    return (
        <div className="wo-stack wo-gap">
            <Form action={url} keep confirm={t('page.client-work.acceptSure', { code: x.code })}>{fields('accept')}<Submit className="btn btn-primary">{t('page.client-work.accept')}</Submit></Form>
            {p.limit === null || x.asked < p.limit ? (
                <Form action={url} keep className="wo-inline" draft={`client-work:${x.id}:${x.version}`}>{fields('return')}
                    <textarea name="note" rows={2} maxLength={2000} required placeholder={t('page.client-work.what')} aria-label={t('page.client-work.what')} />
                    <Submit className="btn">{t('page.client-work.change')}{p.limit !== null && ` (${x.asked}/${p.limit})`}</Submit>
                </Form>
            ) : <p className="wo-none">{t('page.client-work.noMore', { n: p.limit })}</p>}
        </div>
    );
}

/** Everything that waits, accepted at once: below the results, naming what is accepted; the confirmation names it again */
function AcceptAll({ p, count }: { p: Props; count: number }) {
    const more = count - p.delivered.length;
    const rest = more > 0 ? t('page.client-work.acceptAllMore', { n: more }) : '';
    return (
        <Panel id="accept-all" title={t('page.client-work.acceptAllTitle')}>
            <p className="wo-state">{t('page.client-work.acceptAllHint')}</p>
            <ul className="wo-list">{p.delivered.map((x) => <li key={x.id}><span className="wo-sent-name"><b>{x.code}</b> {x.title}</span><small>{t('work.version', { n: x.version })}</small></li>)}</ul>
            {rest && <p className="wo-state">{rest}</p>}
            <Form action="/client/work/accept-all" keep className="br-actions wo-gap" confirm={[t('page.client-work.acceptAllSure', { n: count }), [p.delivered.map((x) => x.code).join(', '), rest].filter(Boolean).join('\n')].join('\n\n')}>
                <input type="hidden" name="production" value={p.production.id} /><input type="hidden" name="until" value={p.now} />
                <Submit className="btn">{t('page.client-work.acceptAll', { n: count })}</Submit>
            </Form>
        </Panel>
    );
}

export default function ClientWorkPage(p: Props) {
    useFresh(60_000);
    const c = p.counts;
    const { id } = p.production;
    const zip = (delivery = '') => `/client/work/delivery.zip?${new URLSearchParams({ production: id, ...(delivery ? { delivery } : {}) })}`;
    const waiting = c?.delivered ?? 0;
    return (
        <TaskPage head={p} back={{ href: '/client', text: t('delivery.ClientList.myProjects') }} title={p.production.title} lead={p.dueOn && t('page.client-work.expected', { date: p.dueOn })}
            actions={c && c.delivered + c.accepted > 0 && <a className="btn" href={zip()} download=""><Ic name="download" />{t('page.client-work.downloadAll')}</a>}>
            {c && <dl className="wo-facts">{(['total', 'done', 'delivered', 'accepted'] as const).map((k) => <div key={k}><dt>{t(`page.client-work.${k}`, { word: wordOf(p) })}</dt><dd>{c[k]}</dd></div>)}</dl>}
            <h2 className="wo-h2">{t('page.client-work.toCheck')}</h2>
            {p.days && p.delivered.length > 0 && <p className="wo-state">{t('page.client-work.auto', { n: p.days })}</p>}
            {!p.delivered.length && <div className="br-card"><p className="br-empty">{t('page.client-work.nothing')}</p></div>}
            {p.delivered.map((x) => (
                <Panel key={x.id} title={`${x.code} ${x.title}`} hint={`${t('work.version', { n: x.version })} · ${fmtDay(x.deliveredAt)}`}>
                    <Result x={x} />
                    {x.acceptAt && <p className="wo-state">{t('common.acceptedWithNoAnswer', { date: fmtMinute(x.acceptAt) })}</p>}
                    {p.decides && <Answer p={p} x={x} />}
                </Panel>
            ))}
            <Pager p={{ page: p.page, pages: p.pages, total: waiting, from: (p.page - 1) * SIZE + 1, to: Math.min(p.page * SIZE, waiting) }} href={`/client/work?production=${encodeURIComponent(id)}`} />
            {p.decides && waiting > 1 && p.delivered.length > 0 && <AcceptAll p={p} count={waiting} />}
            {Boolean(p.changing?.length) && (
                <>
                    <h2 className="wo-h2">{t('page.client-work.changing')}</h2>
                    <p className="wo-state">{t('page.client-work.changingHint')}</p>
                    {p.changing!.map((x) => <Panel key={x.id} title={`${x.code} ${x.title}`} hint={t('page.client-work.askedOn', { date: fmtDay(x.at) })}><pre className="wo-text">{x.note}</pre></Panel>)}
                </>
            )}
            {p.accepted.length > 0 && <details className="br-section"><summary>{t('page.client-work.acceptedList', { n: c?.accepted ?? p.accepted.length })}</summary><div className="br-section-body wo-stack">{p.accepted.map((x) => <div key={x.id}><b>{x.code}</b> {x.title}<Result x={x} /></div>)}</div></details>}
            {p.deliveries.length > 0 && (
                <details className="br-section"><summary>{t('page.client-work.deliveries', { n: p.deliveries.length })}</summary>
                    <ul className="br-section-body wo-past">{p.deliveries.map((d) => (
                        <li key={d.id}><span><b>{t('common.deliveryNo', { n: d.n })}</b> · {fmtDay(d.at)} · {t('common.nTasks', { n: d.tasks })}</span><a className="btn btn-small" href={zip(d.id)} download="">{t('page.client-work.download')}</a></li>
                    ))}</ul>
                </details>
            )}
            {p.decides && <Panel id="send-files" title={t('page.client-work.send')} hint={t('page.client-work.sendHint')}><SendFiles id={id} /></Panel>}
        </TaskPage>
    );
}
