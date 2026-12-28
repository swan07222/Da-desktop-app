// A general project's tasks (the site's /work?production=): mine, the ones free to take below them, what is finished, and for who
// runs the project all of them, to look at
import { useEffect } from 'react';
import { openOutside } from '../../app/router';
import { t } from '../../shared/i18n/i18n';
import { cx, Ic } from '../../shared/ui/bits';
import { Form, Submit } from '../../shared/ui/form';
import { Pager } from '../../shared/ui/Pager';
import { projectHref } from '../shell/places';
import { Due, guideUrl, type Head, itemUrl, Pay, type Row, Status, TaskPage, useFresh, wordOf } from './parts';
import { PlaceTabs } from './PlaceTabs';

type Free = { items: Row[]; total: number; page: number; pages: number };
type Props = Head & {
    views: string[]; view: string; q: string; status: string; batchId: string; total: number; page: number; pages: number; items: Row[];
    /** my tasks only: the ones free to take (toFree: opened to take one) */
    free: Free | null; toFree: boolean;
    batches: { id: string; name: string }[]; weekHours: number | null; workHours: number | null; noPay: boolean;
};
const STATUSES = ['todo', 'doing', 'late', 'asked', 'stopped', 'submitted', 'returned', 'approved', 'delivered', 'accepted', 'cancelled'];
const SIZE = 50;
const paged = (x: { page: number; pages: number; total: number }) => ({ page: x.page, pages: x.pages, total: x.total, from: (x.page - 1) * SIZE + 1, to: Math.min(x.page * SIZE, x.total) });
const pick = (e: React.ChangeEvent<HTMLSelectElement>) => e.currentTarget.form?.requestSubmit();

export default function WorkPage(p: Props) {
    useFresh();
    const id = p.production.id;
    const query = new URLSearchParams(Object.entries({ production: id, view: p.view, q: p.q, status: p.status, batch: p.batchId }).filter(([, v]) => v));
    useEffect(() => { if (p.toFree) document.getElementById('free')?.scrollIntoView({ block: 'start' }); }, [p.toFree]);
    return (
        <TaskPage head={p} top={<PlaceTabs here={id} />} title={p.production.title} lead={t('page.work.lead', { n: p.total, word: wordOf(p) })}
            actions={<>
                {p.view === 'mine' && <Form action="/work/next"><input type="hidden" name="production" value={id} /><Submit className="btn btn-primary">{t('page.work.next')}</Submit></Form>}
                <a className="btn" href={guideUrl(id)}><Ic name="file" />{t('work.about')}</a>
                {p.may?.staff && <button type="button" className="btn" title={t('desk.work.staffOnWebsite')} onClick={() => openOutside(projectHref(id))}><Ic name="link" />{t('desk.work.onWebsite')}</button>}
            </>}>
            {p.views.filter((v) => v !== 'deliver').length > 1 && (
                <nav className="wo-places" aria-label={t('page.work.lists')}>
                    {p.views.filter((v) => v !== 'deliver').map((v) => <a key={v} className={cx('wk-tab', v === p.view && 'is-active')} aria-current={v === p.view ? 'page' : undefined} href={`${projectHref(id)}&view=${v}`}>{t(`page.work.view.${v}`)}</a>)}
                </nav>
            )}
            <Form method="get" action="/work" className="wo-filter" key={query.toString()}>
                <input type="hidden" name="production" value={id} /><input type="hidden" name="view" value={p.view} />
                <input type="search" name="q" defaultValue={p.q} placeholder={t('page.work.search')} aria-label={t('page.work.search')} />
                {p.view !== 'finished' && (
                    <select name="status" defaultValue={p.status} aria-label={t('page.work.status')} onChange={pick}>
                        <option value="">{t(p.view === 'mine' ? 'page.work.notClosed' : 'page.work.anyStatus')}</option>
                        {STATUSES.map((s) => <option key={s} value={s}>{t(`work.status.${s}`)}</option>)}
                    </select>
                )}
                {p.batches.length > 1 && (
                    <select name="batch" defaultValue={p.batchId} aria-label={t('work.batch')} onChange={pick}>
                        <option value="">{t('page.work.anyBatch')}</option>
                        {p.batches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                )}
                <Submit className="btn">{t('page.work.find')}</Submit>
            </Form>
            {p.items.length ? <Rows p={p} items={p.items} /> : <div className="br-card"><p className="br-empty">{t(`page.work.none.${p.q || p.status || p.batchId ? 'found' : p.view}`)}</p></div>}
            <Pager p={paged(p)} href={`/work?${query}`} />
            {p.free && (
                <section id="free" className="wo-free" aria-labelledby="free-h">
                    <h2 className="wo-h2" id="free-h">{t('page.work.free')} <span className="wo-n">{p.free.total}</span></h2>
                    {p.free.items.length ? <Rows p={p} items={p.free.items} free /> : <div className="br-card"><p className="br-empty">{t(p.q ? 'page.work.none.found' : 'page.work.none.open')}</p></div>}
                    <Pager p={paged(p.free)} href={`/work?${query}`} param="free" />
                </section>
            )}
            {p.view === 'mine' && (
                <Form action="/work/my-hours" keep className="wo-inline wo-gap">
                    <input type="hidden" name="production" value={id} />
                    <label>{t('page.work.myHours')} <input type="number" name="weekHours" min={1} max={168} step="any" defaultValue={p.weekHours ?? ''} /></label>
                    <Submit className="btn btn-small">{t('work.save')}</Submit>
                </Form>
            )}
        </TaskPage>
    );
}

/** A list of tasks. free: each has a Take button */
function Rows({ p, items, free = false }: { p: Props; items: Row[]; free?: boolean }) {
    return (
        <div className="wo-scroll">
            <table className="wo-table is-cards">
                <thead><tr>
                    <th>{t('work.number')}</th><th>{t('work.state')}</th>{p.may?.staff && <th>{t('work.person')}</th>}
                    <th>{t('work.due')}</th>{p.seesPay && <th>{t('work.pay')}</th>}<th><span className="sr-only">{t('page.work.open')}</span></th>
                </tr></thead>
                <tbody>
                    {items.map((r) => (
                        <tr key={r.id}>
                            <td>
                                <a className="wo-code" href={itemUrl(r.id)}>{r.code}</a>
                                {r.priority > 0 && <span className="br-pill is-todo">{t('work.urgent')}</span>}
                                {r.asked.map((a) => <span key={a} className={cx('br-pill', a === 'stopped' ? 'is-rejected' : 'is-new')}>{t(`work.asked.${a}`)}</span>)}
                                {r.title && <span className="wo-title">{r.title}</span>}
                            </td>
                            <td><Status of={r.status} />{r.round > 1 && <small> {t('work.round', { n: r.round })}</small>}</td>
                            {p.may?.staff && <td data-label={t('work.person')}>{r.worker || <span className="wo-none">—</span>}</td>}
                            <td data-label={t('work.due')}><Due at={r.due} late={r.late} /></td>
                            {p.seesPay && <td data-label={t('work.pay')}><Pay fen={r.pay} none={p.noPay} /></td>}
                            <td className="wo-do">{free
                                ? <Form action={`${itemUrl(r.id)}/claim`} confirm={r.pay === null && p.seesPay && !p.noPay ? t('work.claimUnpriced') : undefined}><Submit className="btn btn-primary btn-small">{t('page.work.claim')}{p.workHours && (!r.due || r.passed) ? ` · ${t('work.hoursToFinish', { n: p.workHours })}` : ''}</Submit></Form>
                                : <a className="btn btn-small" href={itemUrl(r.id)}>{t('page.work.open')}</a>}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
