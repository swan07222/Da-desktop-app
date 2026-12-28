import { fmtDay } from '../../shared/lib/format';
import { t } from '../../shared/i18n/i18n';
import { cx } from '../../shared/ui/bits';
import type { Changes, SignedPartial, Stage } from './types';

/** "4 of 6 approved · 1 in review · 1 could not be finished" (the parts that are 0 are left out) */
export const countsText = (c: { total: number; approved: number; abandoned?: number; review?: number; notStarted?: number }) => [
    t('delivery.status.approvedOf', { approved: c.approved, total: c.total }),
    c.review && t('delivery.status.inReview', { n: c.review }), c.notStarted && t('delivery.status.notStarted', { n: c.notStarted }), c.abandoned && t('delivery.status.abandoned', { n: c.abandoned })
].filter(Boolean).join(' · ');

/** A delivery version for people: its release date and its number; its hash only when it has none */
export const versionLabel = (d: { at: string; versionNo?: number; version: string }) => (d.versionNo ? t('delivery.status.version', { date: fmtDay(d.at), no: d.versionNo }) : (d.version || '—').slice(0, 8));

/** "Signed off", or "Signed off (partial 3 of 6)" */
export const signedOffText = (partial?: SignedPartial) => (partial ? t('ui.delivery.signedOffPartial', { n: partial.shots, of: partial.of }) : t('ui.delivery.signedOff'));

const STAGE: Record<Exclude<Stage, 'signed'>, string> = {
    production: 'ui.delivery.inProduction', ready: 'ui.delivery.readyToPackage', updating: 'ui.delivery.deliveryBeingUpdated', awaiting: 'ui.delivery.awaitingSignOff', changes: 'ui.delivery.changesRequested'
};
export const DeliveryState = ({ stage, partial }: { stage: Stage; partial?: SignedPartial }) => (
    <span className={cx('workflow-status cl-state', stage === 'signed' ? 'is-ink' : stage !== 'production' && 'is-blue')}>{stage === 'signed' ? signedOffText(partial) : t(STAGE[stage])}</span>
);

export function DeliveryChanges({ changes }: { changes: Changes | null }) {
    if (!changes) return null;
    const list = ([[changes.added, 'ui.delivery.added'], [changes.revised, 'ui.delivery.revised'], [changes.removed, 'ui.delivery.removed']] as [string[], string][]).filter(([codes]) => codes.length);
    if (!list.length) return <p>{t('ui.delivery.shotRevisionsMatchThePrevious')}</p>;
    return (
        <details className="workflow-history">
            <summary>{t('ui.delivery.whatChangedInThisDelivery')}</summary>
            <ul>{list.map(([codes, label]) => <li key={label}><b>{t(label)} ({codes.length})</b> · {codes.join(', ')}</li>)}</ul>
        </details>
    );
}
