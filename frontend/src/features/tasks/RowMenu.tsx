// The ⋯ menu of a task's row: everything but its one main button, each a plain item of the same menu. What needs words of the person (a
// second check, the final give-up) opens a small dialog
import { useState, type ReactNode } from 'react';
import { visit } from '../../app/router';
import { call } from '../../shared/lib/bridge';
import { startDownload } from '../../shared/lib/downloads';
import { errorText, refused } from '../../shared/lib/errorText';
import { path } from '../../shared/lib/path';
import { t } from '../../shared/i18n/i18n';
import { w } from '../../shared/i18n/words';
import { Menu } from '../../shared/ui/Menu';
import { Form, Submit } from '../../shared/ui/form';
import { confirm, Modal, toast } from '../../shared/ui/overlay';
import { askAboutShot } from '../chat/ask';
import type { Next } from '../studio/StudioButtons';
import { qcLabel, type QcScore } from './QcScore';
import type { HandUpload } from './QuickUpload';
import type { RowProps } from './Row';
import { giveUpDone, giveUpsOf, giveUpText } from './rowText';
import type { RowData } from './rowTypes';

/** The packing kit (the site's workbench/routes/index.js): signed-in workers and staff, whatever their group */
const KIT_URL = '/work/tasker-kit.zip';

/** One of the site's row forms, sent without its screen: the page it answers with is shown, and what it says (bits.tsx Flash). false: it did not get there */
export async function sendRow(to: string, fields: Record<string, string>) {
    try { await visit(to, { method: 'POST', body: new URLSearchParams(fields), keep: true }); return true; } catch (e) { toast.error(errorText(e)); return false; }
}
/** Given up by this person: the list then takes the shot out without saying that somebody took it away (useRows) */
async function giveUp(id: string, to: string, action: string) {
    giveUpDone(id, true);
    if (!(await sendRow(to, { action }))) giveUpDone(id, false);
}

/** Take my upload back from review: asked first, for the clock goes on → true when it is mine to work on again */
export async function takeBack(r: RowData, refresh: () => void): Promise<boolean> {
    if (!(await confirm(t('workbench.Row.cancelReviewConfirm'), { ok: t('workbench.Row.cancelReview'), cancel: t('workbench.Row.keepInReview') }))) return false;
    try {
        const out = await call<{ ok: boolean; message?: string }>('work.withdraw', r.id, r.withdrawId || '');
        if (out.ok) toast(out.message || w().takenBack); else toast.error(out.message || w().errConflict);
        refresh();
        return out.ok;
    } catch (e) {
        // a reviewer opened it a moment ago, a decision was made: the row says so once it is read again
        toast.error(errorText(e));
        if (refused(e)) refresh();
        return false;
    }
}

/** look, fix: someone else's upload in Studio, read only, or to fix it as its team leader (null: not for this person or this row) */
export function RowMenu({ p, base, next, hand, qc, own, free, look, fix }: {
    p: RowProps; base: string; next: Next; hand: HandUpload | null; qc: QcScore | null; own: boolean; free: boolean; look: (() => void) | null; fix: (() => void) | null;
}) {
    const { r, gone, member, tab } = p;
    const words = w();
    const [form, setForm] = useState<'' | 'appeal' | 'final'>('');
    const open = r.state === 'todo' || r.state === 'fix';
    const claim = `${base}/claim?tab=${tab}`;
    const studio = !next.missing;
    const save = (label: string, href: string, name: string, title?: string) => ({ label, icon: 'download', disabled: gone, title, onClick: () => p.onDownload(r, href, name, false) });
    return (
        <>
            {/* my upload in review: a reviewer opens and leaves it without a word to this list, and it can only be taken back in between */}
            <Menu className="wk-more" label="⋯" title={words.moreActions} align="right" onOpen={() => { if (r.withdraw) p.onReread(r); }} items={[
                { label: t('workbench.Row.askAboutThisShot'), icon: 'chat', onClick: () => void askAboutShot(r.id) },
                // the main button waits or uploads: the shot can still be opened
                own && studio && (r.state === 'review' || next.step === 'upload') && {
                    label: words.openShot, icon: 'cube', disabled: Boolean(next.busy), onClick: () => void (next.shot ? next.open() : next.toStudio())
                },
                look && { label: words.reviewInStudio, icon: 'eye', disabled: gone, onClick: look },
                fix && { label: words.fixInStudio, icon: 'pencil', disabled: gone, title: words.fixForTeam, onClick: fix },
                free && studio && { label: words.takeOnly, icon: 'plus', disabled: gone || !member, title: words.takeOnlyTitle, onClick: () => void sendRow(claim, { action: 'take' }) },
                own && open && next.shot?.refused && { label: words.uploadSameAgain, icon: 'upload', disabled: Boolean(next.busy), title: words.uploadSameAgainTitle, onClick: () => void next.upload() },
                hand && {
                    label: r.state === 'review' ? words.replaceByHand : words.uploadByHand, icon: 'upload', disabled: hand.busy || hand.off || Boolean(next.busy),
                    title: free ? words.uploadByHandClaims : undefined, onClick: () => void hand.start()
                },
                own && open && studio && {
                    label: r.rejected ? t('workbench.Row.downloadRejectedUpload') : r.state === 'fix' ? t('workbench.Row.starterZip') : words.plainDownload,
                    icon: 'download', disabled: gone || !member, title: member ? undefined : t('workbench.Row.youAreNotSignedIn'), onClick: () => p.onDownload(r, `${base}/download`, `${r.pkg}.zip`, true)
                },
                open && r.claim === 'other' && r.rejected && save(t('workbench.Row.downloadRejectedUpload'), `${base}/repair-download`, r.rejected, t('workbench.Row.downloadTheRejectedUploadTo')),
                r.sub?.mine && save(r.state === 'fix' ? t('workbench.Row.myLastUpload') : t('workbench.Row.deliverable'), `${base}/result`, r.sub.name),
                r.compare && {
                    label: t('workbench.Row.compare'), icon: 'eye', title: t('workbench.Row.playTheOriginalWithMy'),
                    onClick: () => p.onCompare({ base: `${base}/source`, top: `${base}/result/white?v=${r.compare}`, title: r.file })
                },
                r.sub?.comparison && r.state !== 'fix' && save('comparison.mp4', `${base}/comparison`, 'comparison.mp4'),
                r.sub?.comparison && r.state !== 'fix' && r.sub.mine && save('.sha256', `${base}/sha256`, `${r.sub.name}.sha256`),
                qc && { label: qcLabel(qc), icon: 'gauge', disabled: gone || qc.busy || qc.running, title: t('workbench.Row.qcScoreTitle'), onClick: () => void qc.run() },
                (own || free) && { label: words.packingKit, icon: 'download', onClick: () => startDownload(KIT_URL, 'ybtianke-packing-kit.zip') },
                r.canAppeal && { label: t('workbench.Row.askForASecondCheck'), icon: 'help', onClick: () => setForm('appeal') },
                r.state === 'review' && r.withdraw && {
                    // back to in progress under the same claim: the clock is not extended (review/withdraw.js), said before it happens
                    label: t('workbench.Row.cancelReview'), icon: 'undo', disabled: gone || r.withdraw === 'locked',
                    title: r.withdraw === 'locked' ? t('workbench.Row.cancelReviewLocked') : t('workbench.Row.cancelReviewTitle'), onClick: () => void takeBack(r, p.onRefresh)
                },
                ...giveUpsOf(r).map((g, _i, all) => ({
                    label: all.length > 1 && g.action === 'abandon' ? t('workbench.Row.abandon') : t('workbench.Row.giveUp'), icon: 'undo', danger: g.fee > 0, disabled: gone,
                    onClick: () => void confirm(giveUpText(g, r), { ok: t('workbench.Row.giveUp'), danger: g.fee > 0 }).then((yes) => (yes ? giveUp(r.id, claim, g.action) : undefined))
                })),
                r.canFinalAbandon && { label: t('common.finalAbandon'), icon: 'trash', danger: true, disabled: gone, title: t('workbench.Row.cannotBeDoneMoveIt'), onClick: () => setForm('final') }
            ]} />
            {form === 'appeal' && <AppealDialog r={r} org={p.org} tab={tab} onClose={() => setForm('')} />}
            {form === 'final' && (
                <ReasonDialog title={t('common.finalAbandon')} lead={t('workbench.Row.finalAbandonConfirm')} action={claim} fields={{ action: 'final-abandon' }} max={300} danger
                    label={t('workbench.Row.reasonForFinalAbandon')} note={t('workbench.Row.clientReadsReason')} send={t('workbench.Row.moveToFinalAbandonBox')} onClose={() => setForm('')} />
            )}
        </>
    );
}

/** Disagree with a rejection: ask another reviewer for a second check (the fix clock stops meanwhile) */
export function AppealDialog({ r, org, tab, onClose }: { r: RowData; org: string; tab: string; onClose: () => void }) {
    return (
        <ReasonDialog title={t('workbench.Row.askForASecondCheck')} lead={t('workbench.Row.appealPausesClock')} action={path`/${org}/work/tasks/${r.id}/appeal?tab=${tab}`} max={500}
            label={t('workbench.Row.whyYouDisagree')} placeholder={t('workbench.Row.whyYouDisagreeEG')} note={t('workbench.Row.oncePerVersionYouCan')} send={t('workbench.Row.askForASecondCheck')} onClose={onClose} />
    );
}

/** One reason and a button, sent as the site's form (lead: what it does); an answer without an error closes it */
function ReasonDialog({ title, lead, action, fields = {}, label, placeholder, note, max, send, danger = false, onClose }: {
    title: string; lead: ReactNode; action: string; fields?: Record<string, string>; label: string; placeholder?: string; note: string; max: number; send: string; danger?: boolean; onClose: () => void;
}) {
    return (
        <Modal title={title} onClose={onClose}>
            <Form action={action} className="dk-reason" keep after={(page) => { if (!page?.props.errorMsg) onClose(); }}>
                <p className="ac-lead">{lead}</p>
                {Object.entries(fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
                <label><span>{label}</span><textarea name="reason" rows={4} maxLength={max} required placeholder={placeholder} data-autofocus /></label>
                <small className="dk-note">{note}</small>
                <div className="dk-actions">
                    <Submit className={danger ? 'btn btn-danger' : 'btn btn-primary'}>{send}</Submit>
                    <button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button>
                </div>
            </Form>
        </Modal>
    );
}
