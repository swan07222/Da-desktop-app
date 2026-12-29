// A client's projects (the site's /client): each task package and general project, how far it is, and its delivery
import { go } from '../../app/router';
import { fmtDay, fmtMinute } from '../../shared/lib/format';
import { t } from '../../shared/i18n/i18n';
import { cx, Ic } from '../../shared/ui/bits';
import { Shell } from '../shell/Shell';
import { ClientProject } from './ClientProject';
import { countsText, DeliveryState } from './status';
import type { Feedback, Project, SignedPartial, Stage } from './types';

type Item = {
    id: string; title: string; productionId?: string; productionTitle?: string; approved: number; total: number; review: number; abandoned?: number; pct: number; stage: Stage; signedPartial?: SignedPartial;
    createdAt: string; deadline: string; delivery: boolean; /** waits for the client's answer */ ready: boolean; /** counts as signed off from then on with no answer (ISO) */ autoSignoffAt?: string;
};
/** A general project the client can follow. waiting: tasks delivered and not answered; sent: delivered so far */
type General = { id: string; title: string; dueOn: string; total: number; done: number; waiting: number; sent: number; /** the first waiting task that counts as accepted with no answer (ISO) */ acceptAt?: string };
type Props = { list?: Item[]; general?: General[]; readyOnly?: boolean; /** may post a project (Projects) */ canPost?: boolean; project?: Project; ok?: string; feedback?: Feedback | null };

const Bar = ({ pct }: { pct: number }) => <span className="cl-bar"><span className="st-bar-track"><span style={{ width: `${pct}%` }} /></span><em>{pct}%</em></span>;
const packageUrl = (id: string) => `/client/projects/${encodeURIComponent(id)}`;

function Actions({ to, waits, zip }: { to: string; waits: boolean; zip: string }) {
    return (
        <span className="cl-acts">
            <a className={cx('btn', waits && 'btn-primary')} href={to}>{t(waits ? 'delivery.ClientList.reviewDelivery' : 'delivery.ClientList.open')}</a>
            {zip && <a className="btn" href={zip} download=""><Ic name="download" />{t('delivery.ClientList.downloadDelivery')}</a>}
        </span>
    );
}

function List({ list, general, readyOnly, canPost }: { list: Item[]; general: General[]; readyOnly: boolean; canPost: boolean }) {
    const groups = new Map<string, { title: string; items: Item[] }>();
    for (const p of list) {
        const key = p.productionId || '';
        if (!groups.has(key)) groups.set(key, { title: p.productionTitle || t('delivery.ClientList.noProject'), items: [] });
        groups.get(key)!.items.push(p);
    }
    return (
        <>
            <header className="dk-head">
                <div><h1>{t(readyOnly ? 'delivery.ClientList.deliveriesToSignOff' : 'delivery.ClientList.myProjects')}</h1><p className="dk-note">{t('delivery.ClientList.progressOfYourProjectsDelivery')}</p></div>
                <div className="dk-actions">
                    {readyOnly ? <a className="btn" href="/client">{t('delivery.ClientList.allProjects')}</a>
                        : canPost && <button type="button" className="btn" onClick={() => void go('/desk/hall/new')}><Ic name="plus" />{t('delivery.ClientList.startANewRequest')}</button>}
                </div>
            </header>
            {!list.length && !general.length && (
                <div className="ac-card">
                    <b>{t(readyOnly ? 'delivery.ClientList.noDeliveriesWaitingForSign' : 'delivery.ClientList.noProjectsLinkedToYou')}</b>
                    {!readyOnly && <p>{t('delivery.ClientList.onceYourProjectStartsWe')}</p>}
                </div>
            )}
            {general.map((g) => {
                const to = `/client/work?production=${encodeURIComponent(g.id)}`;
                return (
                    <section key={g.id} className="cl-group">
                        <h2 className="cl-group-h">{g.title}</h2>
                        <ul className="st-links cl-list"><li className="cl-item">
                            <a className="cl-link" href={to}>
                                <span className="cl-main"><span className="cl-status">{t('delivery.ClientList.tasksDone', { done: g.done, total: g.total })}{g.waiting > 0 && ` · ${t('delivery.ClientList.tasksWaiting', { n: g.waiting })}`}</span>{g.dueOn && <small>{t('common.due')}{g.dueOn}</small>}{g.waiting > 0 && g.acceptAt && <small>{t('common.firstAcceptedWithNoAnswer', { date: fmtMinute(g.acceptAt) })}</small>}</span>
                                <Bar pct={g.total ? Math.floor((g.done / g.total) * 100) : 0} />
                            </a>
                            <Actions to={to} waits={g.waiting > 0} zip={g.sent > 0 ? `/client/work/delivery.zip?production=${encodeURIComponent(g.id)}` : ''} />
                        </li></ul>
                    </section>
                );
            })}
            {[...groups].map(([key, g]) => (
                <section key={key} className="cl-group">
                    <h2 className="cl-group-h">{g.title}</h2>
                    <ul className="st-links cl-list">
                        {g.items.map((p) => (
                            <li className="cl-item" key={p.id}>
                                <a className="cl-link" href={packageUrl(p.id)}>
                                    <span className="cl-main">
                                        <b>{p.title}</b>
                                        <span className="cl-status">{countsText(p)} · <DeliveryState stage={p.stage} partial={p.signedPartial} /></span>
                                        <small>{t('common.nShots', { n: p.total })} · {t('delivery.ClientList.started')}{fmtDay(p.createdAt)}{p.deadline && ` · ${t('common.due')}${fmtDay(p.deadline)}`}</small>
                                        {p.ready && p.autoSignoffAt && <small>{t('common.acceptedWithNoAnswer', { date: fmtMinute(p.autoSignoffAt) })}</small>}
                                    </span>
                                    <Bar pct={p.pct} />
                                </a>
                                <Actions to={packageUrl(p.id)} waits={p.ready} zip={p.delivery ? `${packageUrl(p.id)}/delivery` : ''} />
                            </li>
                        ))}
                    </ul>
                </section>
            ))}
        </>
    );
}

export default function ClientPage({ list, general, readyOnly, canPost, project, ok, feedback }: Props) {
    return (
        <Shell>
            <main id="main" className="dk-main">
                {project ? <ClientProject p={project} ok={ok || ''} feedback={feedback || null} /> : <List list={list || []} general={general || []} readyOnly={Boolean(readyOnly)} canPost={Boolean(canPost)} />}
            </main>
        </Shell>
    );
}
