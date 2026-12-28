// My pay (the site's /earnings), to read: what is in review, approved, waiting for payment and paid, the statements with their
// lines, and the approved shots that are on none yet. How one is paid, and looking at someone else's pay, stay on the site.
import { useState } from 'react';
import { go, openOutside } from '../../app/router';
import { fmtCnyMinor, fmtDay, fmtDur, fmtTimeFull } from '../../shared/lib/format';
import { t } from '../../shared/i18n/i18n';
import { cx, Ic } from '../../shared/ui/bits';
import { Shell } from '../shell/Shell';

type Adjust = { kind: 'work' | 'inspection' | 'abandon' | 'clawback' | 'refund' | 'bonus' | 'correction'; late: boolean; notAttempt?: boolean; returned: boolean; fees: { count: number; minor: number } | null };
type Line = { id: string; at: string; code: string; file: string; project: string; sec: number; minor: number; adjust: Adjust };
type Status = 'ready' | 'processing' | 'paid' | 'void' | 'reversed';
/** amount: what this page counts; total: the whole statement, when that differs */
type Statement = { id: string; month: string; amount: string; total?: string; status: Status; date: string; was: string; reason: string; endReason: string; reference: string; lines: Line[] };
type Month = { month: string; shots: number; sec: number; minor: number; rows: { at: string; name: string; file: string; sec: number; minor: number; adjust: Adjust }[] };
type Sum = { minor: number; count: number };
/** All money is RMB fen, worked out by the site */
type Props = {
    canSetPayout: boolean; payDay: { day: number; next: string } | null; production?: string; review: Sum; approved: Sum; waiting: Sum; paid: Sum;
    /** of the approved pay: what waits for the client's sign-off */ onHold: number; statements: Statement[]; months: Month[];
};
/** Statements shown at first, and how many more "Show more" adds; months open at first */
const PAGE = 10;
const OPEN_MONTHS = 2;

const STATUS: Record<Status, string> = {
    ready: 'page.earnings.confirmedAwaitingPayment', processing: 'page.earnings.paymentProcessing', paid: 'page.earnings.paid', void: 'page.earnings.voided', reversed: 'page.earnings.paymentReturned'
};
const KIND: Partial<Record<Adjust['kind'], string>> = {
    inspection: 'ui.settlement.inspectionFee', abandon: 'ui.settlement.shotAbandonedInspectionFeesBorne', clawback: 'ui.settlement.approvalRevokedAfterPaymentPaid',
    refund: 'ui.settlement.clawbackRefunded', bonus: 'ui.settlement.bonus', correction: 'ui.settlement.correction'
};

/** Why a line pays less, or what it is when it is not a shot's own pay */
export function whyPay(a: Adjust) {
    const half = [a.late && t('ui.settlement.lateSubmission'), a.notAttempt && t('ui.settlement.notARealAttempt'), a.returned && t('ui.settlement.repeatedReturns')].filter(Boolean);
    const kind = KIND[a.kind];
    return [
        half.length > 0 && [t('ui.settlement.halfPay'), ...half].join(' · '),
        a.fees && `${t('ui.settlement.inspectionFeeDeducted', { count: a.fees.count })}${fmtCnyMinor(a.fees.minor)} · ${t('ui.settlement.reviewFeeRate')}`,
        kind && t(kind)
    ].filter((x): x is string => Boolean(x));
}
const isFee = (a: Adjust) => Boolean(a.fees) || a.kind === 'inspection';

function Lines({ rows }: { rows: { key: string; at: string; name: string; more: string; sec: number; minor: number; adjust: Adjust }[] }) {
    return (
        <div className="ml-log">
            {rows.map((r) => (
                <div key={r.key} className="ml-row ern-row">
                    <span title={fmtTimeFull(r.at)}>{fmtDay(r.at)}</span><span><b>{r.name}</b></span><span title={r.more}>{r.more}</span><span>{fmtDur(r.sec)}</span>
                    <span><b>{fmtCnyMinor(r.minor)}</b>{whyPay(r.adjust).map((x) => <small key={x} className="ern-adjustment" title={isFee(r.adjust) ? t('ui.settlement.reviewFeeRule') : undefined}>{x}</small>)}</span>
                </div>
            ))}
        </div>
    );
}

const Tile = ({ of, name, count, main = false }: { of: Sum; name: string; count: string; main?: boolean }) => (
    <div className={cx('st-tile', !of.minor ? 'is-zero' : main && 'is-blue')}><b>{fmtCnyMinor(of.minor)}</b><span>{name} · {count}</span></div>
);
/** An amount that looks wrong: the help conversation opens with it already in the message box */
const Ask = ({ about }: { about: string }) => <button type="button" className="btn" onClick={() => void go(`/chat/help?about=${encodeURIComponent(t('page.earnings.askText', { about }))}`)}><Ic name="chat" />{t('page.earnings.ask')}</button>;
const rowsOf = (m: Month) => m.rows.map((r, i) => ({ ...r, key: `${i}:${r.at}`, more: r.file }));

export default function EarningsPage(p: Props) {
    const [shown, setShown] = useState(PAGE);
    // review fees appear on this page: said once how they are worked out
    const fees = p.months.some((m) => m.rows.some((r) => isFee(r.adjust))) || p.statements.some((s) => s.lines.some((l) => isFee(l.adjust)));
    const shots = (n: number) => t('common.nShots', { n });
    const statements = (n: number) => t('page.earnings.nStatements', { n });
    // a month without a shot of its own has no length either; review fees are counted as what they are
    const head = (m: Month) => {
        const own = m.rows.filter((r) => r.adjust.kind === 'inspection').length;
        const what = m.shots ? `${shots(m.shots)} · ${fmtDur(m.sec)}` : own ? t('page.earnings.nReviewFees', { n: own }) : '';
        return <>{m.month}{what && ` · ${what}`} · <b>{fmtCnyMinor(m.minor)}</b></>;
    };
    const more = p.statements.length - shown;
    return (
        <Shell>
            <main id="main" className="dk-main">
                <header className="dk-head">
                    <div>
                        <h1>{t('page.earnings.myEarnings')}</h1>
                        {p.production && <p className="dk-note">{t('page.earnings.projectScope', { title: p.production })}</p>}
                        <p className="dk-note">{t('page.earnings.earningsAreBasedOnShot')}</p>
                        {fees && <p className="dk-note">{t('page.earnings.reviewFeeNote')}</p>}
                        {p.payDay && <p className="dk-note"><b>{t('page.earnings.payDay', { day: p.payDay.day, next: p.payDay.next })}</b></p>}
                    </div>
                    {p.canSetPayout && <div className="dk-actions"><button type="button" className="btn" title={t('desk.work.onWebsite')} onClick={() => openOutside('/account#payout')}><Ic name="link" />{t('common.payoutPreference')}</button></div>}
                </header>
                <div className="st-tiles ern-stages">
                    <Tile of={p.review} name={t('page.earnings.inReviewEstimate')} count={shots(p.review.count)} />
                    <Tile of={p.approved} name={t('page.earnings.approvedAwaitingConfirmation')} count={shots(p.approved.count)} main />
                    <Tile of={p.waiting} name={t('page.earnings.confirmedAwaitingPayment')} count={statements(p.waiting.count)} />
                    <Tile of={p.paid} name={t('page.earnings.paid')} count={statements(p.paid.count)} />
                </div>
                <h2 className="ern-h">{t('page.earnings.mySettlementStatements')}</h2>
                {!p.statements.length && <p className="ac-card dk-empty">{t('page.earnings.yourStatementsWillAppearHere')}</p>}
                {p.statements.slice(0, shown).map((s) => (
                    <details key={s.id} className="ac-card stl-card">
                        <summary className="stl-head">
                            <b>{s.month} · {s.amount}</b>
                            {s.total && <small className="stl-meta">{t('page.earnings.partOfStatement', { total: s.total })}</small>}
                            {s.was && <small className="stl-meta">{t('page.earnings.adjustedFrom', { amount: s.was })}{s.reason && ` · ${s.reason}`}</small>}
                            <span className={cx('stl-status', `is-${s.status}`)}>{t(STATUS[s.status])}{s.date && ` · ${s.date}`}</span>
                            {s.endReason && <small className="stl-meta">{t('page.earnings.why', { reason: s.endReason })}</small>}
                            <small className="stl-meta" title={s.id}>#{s.id.slice(0, 8)} · {shots(s.lines.filter((l) => l.adjust.kind === 'work').length)}</small>
                        </summary>
                        <Lines rows={s.lines.map((l) => ({ ...l, key: l.id, name: l.code || l.file, more: [l.code && l.file, l.project].filter(Boolean).join(' · ') }))} />
                        <div className="stl-actions">
                            <a className="btn" href={`/earnings/statements/${encodeURIComponent(s.id)}/download`} download=""><Ic name="download" />{t('page.earnings.downloadStatement')}</a>
                            <Ask about={`${s.month} · ${s.amount} · #${s.id.slice(0, 8)}`} />
                            {s.reference && <span>{t('page.earnings.transactionReference')} {s.reference}</span>}
                        </div>
                    </details>
                ))}
                {more > 0 && (
                    <p className="ern-more">
                        <span>{t('page.earnings.showingStatements', { n: shown, total: p.statements.length })}</span>
                        <button type="button" className="btn" onClick={() => setShown((n) => n + PAGE)}>{t('page.earnings.showMoreStatements', { n: Math.min(PAGE, more) })}</button>
                    </p>
                )}
                <h2 className="ern-h">{t('page.earnings.approvedShotsAwaitingFinanceConfirmation')}</h2>
                {p.onHold > 0 && <p className="dk-note">{t('page.earnings.onHold', { amount: fmtCnyMinor(p.onHold) })}</p>}
                {!p.months.length && <p className="ac-card dk-empty">{t('page.earnings.noApprovedShotsAreAwaiting')}</p>}
                {/* older months fold away: their totals stay in sight */}
                {p.months.map((m, i) => (
                    <details key={m.month} className="st-sec" open={i < OPEN_MONTHS}>
                        <summary className="st-h2">{head(m)}</summary>
                        <Lines rows={rowsOf(m)} />
                        <p className="ern-ask"><Ask about={`${m.month} · ${fmtCnyMinor(m.minor)}`} /></p>
                    </details>
                ))}
            </main>
        </Shell>
    );
}
