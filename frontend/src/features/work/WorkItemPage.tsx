// One task of a general project (the site's /work/items/<id>): what to do, handing it in, its versions with their reviews, and the
// talk about it. Changing it, giving it out and reviewing it are done on the site.
import { useRef } from 'react';
import { openOutside } from '../../app/router';
import { useFormDraft } from '../../shared/lib/formDraft';
import { fmtDay, fmtMinute } from '../../shared/lib/format';
import { t } from '../../shared/i18n/i18n';
import { Ic } from '../../shared/ui/bits';
import { Form, Submit } from '../../shared/ui/form';
import { projectHref } from '../shell/places';
import { Files } from './Files';
import { handIn, useHandIn, type Step } from './handin';
import { Due, type FileInfo, guideUrl, type Head, itemUrl, Panel, Pay, type Row, Status, TaskPage, useFresh, type Version } from './parts';
import { UploadBox } from './UploadBox';
import { useUploads } from './uploads';

type Item = Row & {
    note: string; amount: number | null; after: string; helper: string; helperPct: number;
    fields: { name: string; value: string }[]; files: FileInfo[]; filesRemovedAt: string; askTime: { hours: number; why: string } | null;
};
type Rules = {
    may: boolean; why: string; types: string[]; maxMB: number | null; min: number; max: number; names: string[]; nameHasCode: boolean; text: boolean; link: boolean;
    size: (number | null)[]; fps: number | null; seconds: (number | null)[];
};
type Props = Head & {
    item: Item; batch: { id: string; name: string } | null; own: boolean; /** returned more often than the project allows: an admin decides */ stopped: boolean;
    /** a member's task, opened by the leader of their team, who can take it back on the site */ led?: { takeBack: boolean } | null;
    /** its pay is on a statement already */ settled: boolean; take: string; workHours: number | null; versions: Version[];
    history: { at: string; by: string; kind: string; note: string }[];
    /** why it was last sent back, while it is to be corrected */ back?: { from: 'review' | 'client' | 'reopened'; note: string } | null;
    handIn: Rules | null; docs: { id: string; title: string; kind: string; version: number }[]; guide: boolean; watermark: string;
    /** no price: 'none' this project pays outside the site, 'missing' somebody has to set one */ noPrice: '' | 'none' | 'missing';
    /** this person had it before, and their time ended then */ lateFrom: string;
};

export default function WorkItemPage(p: Props) {
    useFresh();
    const { item: i } = p;
    const url = itemUrl(i.id);
    const running = i.status === 'doing' || i.status === 'returned';
    const project = p.production.id;
    const free = i.status === 'todo' && p.may?.work && p.take === 'open';
    return (
        <TaskPage head={p} back={{ href: projectHref(project), text: p.production.title }} title={<>{i.code} <Status of={i.status} /></>} lead={i.title}
            actions={<>
                {p.own && i.status === 'submitted' && <Form action="/work/next"><input type="hidden" name="production" value={project} /><input type="hidden" name="after" value={i.id} /><Submit className="btn btn-primary">{t('common.nextTask')}</Submit></Form>}
                {free && <Form action={`${url}/claim`} confirm={p.noPrice === 'missing' ? t('work.claimUnpriced') : undefined}><Submit className="btn btn-primary">{t('page.work-item.claim')}{p.workHours && (!i.due || i.passed) ? ` · ${t('work.hoursToFinish', { n: p.workHours })}` : ''}</Submit></Form>}
                {(p.may?.staff || p.led?.takeBack) && <button type="button" className="btn" title={p.may?.staff ? t('desk.work.staffOnWebsite') : undefined} onClick={() => openOutside(url)}><Ic name="link" />{t('desk.work.onWebsite')}</button>}
            </>}>
            {i.filesRemovedAt && <p className="wo-state" role="note">{t('work.filesRemoved', { date: fmtDay(i.filesRemovedAt) })}</p>}
            {p.back && <div className="wo-returned" role="note"><b>{t(p.back.from === 'review' ? 'page.work-item.toFix' : `work.back.${p.back.from}`)}</b> {p.back.note || t('page.work-item.seeMarks')}</div>}
            {p.stopped && <p className="wo-state" role="note">{t('page.work-item.stopped')}</p>}
            {i.status === 'todo' && p.lateFrom && <p className="wo-state" role="note">{t('page.work-item.hadBefore', { at: fmtMinute(p.lateFrom) })}</p>}
            <dl className="wo-facts">
                <div><dt>{t('work.due')}</dt><dd>{i.passed ? t(`page.work-item.${p.workHours ? 'datePassed' : 'datePassedFree'}`, { at: fmtMinute(i.due), n: p.workHours || 0 })
                    : !i.due && p.workHours && i.status === 'todo' ? t('page.work-item.hoursAfter', { n: p.workHours }) : <Due at={i.due} late={i.late} />}</dd></div>
                {(i.pay !== null || p.noPrice) && <div><dt>{t('work.pay')}</dt><dd><Pay fen={i.pay} none={p.noPrice === 'none'} /></dd></div>}
                {i.worker && <div><dt>{t('work.person')}</dt><dd>{i.worker}{i.helper && ` + ${i.helper} (${i.helperPct}%)`}</dd></div>}
                {p.batch && <div><dt>{t('work.batch')}</dt><dd>{p.batch.name}</dd></div>}
                {i.amount !== null && <div><dt>{t('work.amount')}</dt><dd>{i.amount}</dd></div>}
                {i.difficulty > 0 && <div><dt>{t('work.difficulty')}</dt><dd>{i.difficulty} / 5</dd></div>}
                {i.after && <div><dt>{t('work.after')}</dt><dd>{i.after}</dd></div>}
                {i.fields.map((f) => <div key={f.name}><dt>{f.name}</dt><dd>{f.value}</dd></div>)}
            </dl>
            <Panel title={t('page.work-item.what')} hint={<a href={guideUrl(project)}>{t('page.work-item.rules')}</a>}>
                {i.note ? <p className="br-note wo-flush">{i.note}</p> : <p className="br-empty">{t('page.work-item.noNote')}</p>}
                {i.files.length > 0 && !i.filesRemovedAt && <Files files={i.files} base={`${url}/file/source`} watermark={p.watermark} />}
                <Docs p={p} />
            </Panel>
            {p.handIn && (p.handIn.may || running) && <HandInBox p={p} rules={p.handIn} />}
            {p.versions.map((v) => <VersionBox key={v.version} v={i.filesRemovedAt ? { ...v, files: [] } : v} url={url} watermark={p.watermark} />)}
            {(p.own || p.may?.staff) && <TalkBox p={p} url={url} running={running} />}
        </TaskPage>
    );
}

function Docs({ p }: { p: Props }) {
    if (!p.docs.length && !p.guide) return null;
    return (
        <dl className="wo-docs">
            {p.guide && <div><dt>{t('page.work-item.guide')}</dt><dd><a href={guideUrl(p.production.id)}>{t('page.work-item.readGuide')}</a></dd></div>}
            {['rules', 'example', 'avoid', 'tool'].map((k) => ({ k, list: p.docs.filter((x) => x.kind === k) })).filter((x) => x.list.length).map(({ k, list }) => (
                <div key={k}><dt>{t(`page.work-item.docs.${k}`)}</dt><dd>{list.map((x) => <a key={x.id} href={`/documents/${encodeURIComponent(x.id)}/file?v=${x.version}`} download={x.title}>{x.title}</a>)}</dd></div>
            ))}
        </dl>
    );
}

/** The project's rules for a hand-in, in words, so nobody learns them from a refusal */
function ruleLines(r: Rules) {
    const range = ([min, max]: (number | null)[]) => (min && max ? `${min}–${max}` : min ? `≥ ${min}` : `≤ ${max}`);
    return [
        r.min > 0 && t('page.work-item.rule.files', { min: r.min, max: r.max }), r.types.length > 0 && t('page.work-item.rule.types', { types: r.types.join(', ') }),
        r.maxMB && t('page.work-item.rule.size', { n: r.maxMB }), r.nameHasCode && t('page.work-item.rule.code'), r.names.length > 0 && t('page.work-item.rule.names', { names: r.names.join(', ') }),
        r.size[0] && t('page.work-item.rule.width', { n: r.size[0] }), r.size[1] && t('page.work-item.rule.height', { n: r.size[1] }), r.fps && t('page.work-item.rule.fps', { n: r.fps }),
        (r.seconds[0] || r.seconds[1]) && t('page.work-item.rule.seconds', { range: range(r.seconds) })
    ].filter((x): x is string => Boolean(x));
}

function HandInBox({ p, rules }: { p: Props; rules: Rules }) {
    const { id, code } = p.item;
    const up = useUploads(id);
    const now = useHandIn(id);
    const form = useRef<HTMLFormElement>(null);
    const drop = useFormDraft(form, rules.may ? `work-handin:${id}` : '');
    if (!rules.may) return <Panel title={t('page.work-item.handIn')}><p className="br-empty">{rules.why}</p></Panel>;
    const files = up.ids.length;
    // said here, not after a try: how many files are still to come
    const short = files < rules.min;
    const off = Boolean(now.step) || up.busy || up.failed || short;
    const send = (step: Step) => {
        const fields = new URLSearchParams([...new FormData(form.current!)].filter(([, v]) => typeof v === 'string') as [string, string][]);
        void handIn({ id, code, version: p.versions[0]?.version ?? 0 }, step, fields, up.ids, () => { drop(); form.current?.reset(); });
    };
    const lines = ruleLines(rules);
    const said = now.found && [...now.found.errors, ...now.found.warnings];
    return (
        <Panel title={t(p.versions.length ? 'page.work-item.handInAgain' : 'page.work-item.handIn')} id="hand-in">
            {lines.length > 0 && <ul className="wo-rules">{lines.map((x) => <li key={x}>{x}</li>)}</ul>}
            <UploadBox into={id} sent={up.sent} rules={{ types: rules.types, maxMB: rules.maxMB }} multiple={rules.max > 1} />
            <form ref={form} className="br-form wo-gap" onSubmit={(e) => { e.preventDefault(); if (!off) send('submit'); }}>
                {rules.text && <label className="br-field"><span className="br-label">{t('page.work-item.text')}</span><textarea name="body" maxLength={50000} rows={8} /></label>}
                {rules.link && <label className="br-field"><span className="br-label">{t('page.work-item.link')}</span><input type="url" name="link" maxLength={2000} placeholder="https://" /></label>}
                <label className="br-field"><span className="br-label">{t('page.work-item.noteToReviewer')}</span><textarea name="note" maxLength={2000} rows={2} /></label>
                <div aria-live="polite">
                    {now.found && (
                        <div className={now.found.ok ? 'wo-fine' : 'wo-returned'}>
                            <b>{t(now.found.ok ? 'page.work-item.checksFine' : 'page.work-item.checksFound')}</b>
                            {said && said.length > 0 && <ul>{said.map((x) => <li key={x}>{x}</li>)}</ul>}
                        </div>
                    )}
                </div>
                {now.long && <p className="br-help" role="status">{t('desk.work.checkGoesOn')}</p>}
                <div className="br-actions">
                    <button type="submit" className="btn btn-primary" disabled={off}>{t(now.step === 'submit' ? 'page.work-item.sending' : 'page.work-item.submit')}</button>
                    <button type="button" className="btn" disabled={off} onClick={() => send('check')}>{t(now.step === 'check' ? 'page.work-item.checking' : 'page.work-item.checkFirst')}</button>
                    <span className="wo-none">{up.busy ? t('page.work-item.stillUploading') : up.failed ? t('page.work-item.removeFailed') : short ? t('desk.work.needFiles', { min: rules.min, max: rules.max }) : ''}</span>
                </div>
            </form>
        </Panel>
    );
}

/** A version handed in, with its reviews */
function VersionBox({ v, url, watermark }: { v: Version; url: string; watermark: string }) {
    return (
        <Panel title={<>{t('work.version', { n: v.version })} {v.late && <span className="br-pill is-rejected">{t('work.late')}</span>}</>} hint={`${v.by} · ${fmtMinute(v.at)}`}>
            {v.reviews.map((r) => (
                <div key={`${r.round}:${r.at}`} className={r.ok ? 'wo-fine' : 'wo-returned'}>
                    <b>{t(r.ok ? 'work.reviewApproved' : 'work.reviewReturned')}</b> <small>{[r.by, fmtMinute(r.at)].filter(Boolean).join(' · ')}</small>
                    {[...r.reasons, r.note].filter(Boolean).length > 0 && <p>{[...r.reasons, r.note].filter(Boolean).join(' · ')}</p>}
                </div>
            ))}
            {v.note && <p className="br-note wo-flush">{v.note}</p>}
            {v.body && <pre className="wo-text">{v.body}</pre>}
            {v.link && <p><a href={v.link}>{v.link}</a></p>}
            {v.warnings.length > 0 && <ul className="wo-rules">{v.warnings.map((x) => <li key={x}>{x}</li>)}</ul>}
            <Files files={v.files} base={`${url}/file/v${v.version}`} marks={v.reviews.flatMap((r) => r.marks)} marksUrl={`${url}/marks`} watermark={watermark} />
        </Panel>
    );
}

function TalkBox({ p, url, running }: { p: Props; url: string; running: boolean }) {
    const mine = p.own && running;
    const ask = t(p.own ? 'page.work-item.ask' : 'page.work-item.answer');
    const why = <input type="text" name="note" maxLength={500} placeholder={t('page.work-item.why')} aria-label={t('page.work-item.why')} />;
    return (
        <Panel title={t('page.work-item.talk')} id="talk">
            <ol className="wo-log">
                {p.history.map((h, n) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: a log, only added to
                    <li key={n} className={h.kind === 'question' || h.kind === 'answer' ? 'is-said' : ''}><small>{fmtMinute(h.at)}</small> <b>{t(`work.log.${h.kind}`)}</b> {h.by}{h.note && <span>{h.note}</span>}</li>
                ))}
            </ol>
            {/* (drawn anew once the site has it: the field is empty again) */}
            <Form action={`${url}/talk`} keep className="wo-inline" key={p.history.length} draft={`work-talk:${p.item.id}`}>
                <textarea name="note" rows={2} maxLength={2000} required aria-label={ask} placeholder={ask} />
                <Submit className="btn">{t('page.work-item.send')}</Submit>
            </Form>
            {mine && !p.item.askTime && (
                <details><summary>{t('page.work-item.moreTime')}</summary>
                    <Form action={`${url}/time`} keep className="wo-inline">
                        <label>{t('page.work-item.hours')} <input type="number" name="hours" min={1} max={2000} required /></label>{why}
                        <Submit className="btn">{t('page.work-item.send')}</Submit>
                    </Form>
                </details>
            )}
            {p.item.askTime && <p className="wo-state">{t('page.work-item.askedTime', { n: p.item.askTime.hours })} {p.item.askTime.why}</p>}
            {mine && (
                <details><summary>{t('page.work-item.giveBack')}</summary>
                    {/* with its pay on a statement already, the question says what that costs them */}
                    <Form action={`${url}/release`} confirm={[t('page.work-item.giveBackSure'), p.settled && t('page.work-item.payBack')].filter(Boolean).join(' ')} className="wo-inline">
                        {why}<Submit className="btn">{t('page.work-item.giveBack')}</Submit>
                    </Form>
                </details>
            )}
        </Panel>
    );
}
