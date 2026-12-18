/** The parts of the workbench page around the list (pages/org-work.tsx): the project bar, the short guide, my shots, empty tabs, the preview */
import { useEffect, useRef } from 'react';
import { t } from '../../shared/i18n/i18n';
import { Ic, IconButton } from '../../shared/ui/bits';
import { Dialog } from '../../shared/ui/overlay';
import type { Head } from './parts';
import type { RowData } from './Row';

export type Tab = RowData['state'];
/** my open shots against the limit (max 0: no limit), fixes waiting, and the nearest clocks in ms (backend/src/app/pages/org-work.js) */
export type Mine = { open: number; max: number; fixes: number; releaseAt: number | null; halfPayAt: number | null; fixAt: number | null };
type TabProps = { tab: Tab; tabs: Head['tabs'] };
export type Preview = { src: string; title: string; note: string; at?: number };

export function Guide({ v, test, onClose }: { v: string; test: boolean; onClose: () => void }) {
    const ref = useRef<HTMLElement>(null);
    useEffect(() => { ref.current?.scrollIntoView({ block: 'nearest' }); }, []);
    const steps = [
        [t('common.download'), t('page.org-work.selectClaimDownloadVideoTo')],
        [t('page.org-work.build'), t('page.org-work.matchTheShotInBlender')],
        [t('page.org-work.export'), t('page.org-work.renderTheWhiteModelVideo')],
        [t('common.upload'), t('page.org-work.chooseTheWhiteModelVideo')],
        [t('common.review'), t('page.org-work.approvedOrSentBackWith')]
    ];
    return (
        <section className="wk-guide js-guide" aria-labelledby="wkGuideTitle" ref={ref}>
            <div className="wk-guide-head">
                <h2 id="wkGuideTitle">{t('page.org-work.howItWorks')}</h2>
                <IconButton className="js-guide-close" label={t('page.org-work.hideThisGuide')} onClick={onClose} />
            </div>
            <ol className="wk-steps">{steps.map(([a, b]) => <li key={a}><b>{a}</b><span>{b}</span></li>)}</ol>
            <p className="wk-guide-foot">
                {test && <span className="wk-guide-test"><span className="test-tag">{t('common.test2')}</span>{t('page.org-work.tasksMarkedTestAreFor')}</span>}
                <a href={`/static/models/character-base.blend?v=${v}`} download>{t('page.org-work.downloadBlenderBaseModel')}</a>
                <a href="/policy#rules">{t('page.org-work.packageRulesBlenderAddOn')}</a>
                <a href="/chat">{t('page.org-work.messageTheDispatcher')}</a>
            </p>
        </section>
    );
}

export function Empty({ tab, tabs }: TabProps) {
    const item = Object.fromEntries(tabs.map((x) => [x.key, x])) as Record<Tab, Head['tabs'][number]>;
    const link = (href: string, text: string) => <a className="og-empty-link" href={href}>{text}</a>;
    const fix = item.fix.n > 0 && link(item.fix.href, t('page.org-work.openNeedsFix', { n: item.fix.n }));
    const take = link(item.todo.href, item.todo.n ? t('page.org-work.takeANewTaskFrom', { n: item.todo.n }) : t('page.org-work.backToToDo'));
    const text: Record<Tab, [string, string]> = {
        todo: [t('page.org-work.nothingToDoRightNow'), t('page.org-work.newAssignmentsAppearHereRejected')],
        fix: [t('page.org-work.noFixesNeeded'), t('page.org-work.whenTheDispatcherRejectsA')],
        review: [t('page.org-work.nothingWaitingForReview'), t('page.org-work.packagesYouUploadAppearHere')],
        approved: [t('page.org-work.noApprovedTasksYet'), t('page.org-work.approvedWorkIsListedHere')],
        final: [t('page.org-work.noClientApprovedTasksYet'), t('page.org-work.clientApprovedWorkIsListedHere')]
    };
    return (
        <div className="og-empty">
            <h3>{text[tab][0]}</h3><p>{text[tab][1]}</p>
            {tab === 'todo' && fix}
            {tab === 'fix' && take}
            {tab === 'review' && <>{fix}{' '}{take}</>}
            {tab === 'approved' && item.review.n > 0 && link(item.review.href, t('page.org-work.seeWhatIsInReview', { n: item.review.n }))}
        </div>
    );
}

/** The video of a shot; from a time in a note it opens paused at that moment. */
export function PreviewDialog({ p, onClose }: { p: Preview; onClose: () => void }) {
    const video = useRef<HTMLVideoElement>(null);
    useEffect(() => {
        const v = video.current!;
        if (p.at === undefined) v.play().catch(() => {}); // else: people press play
        return () => { v.pause(); v.removeAttribute('src'); v.load(); };
    }, [p]);
    return (
        <Dialog className="og-modal" onClose={onClose} label={p.title}>
            <div className="og-modal-box">
                <div className="og-modal-head">
                    <span className="og-modal-title">{p.title}</span>
                    <button type="button" className="og-modal-close" aria-label={t('page.org-work.closePreview')} onClick={onClose}><Ic name="x" /></button>
                </div>
                <video ref={video} src={p.src} controls playsInline preload={p.at === undefined ? 'none' : 'auto'}
                    onLoadedMetadata={(e) => {
                        if (p.at === undefined) return;
                        const v = e.currentTarget;
                        v.currentTime = Math.min(p.at, Math.max(0, (v.duration || p.at) - 0.05));
                        v.pause();
                    }} />
                <p className="og-modal-note">{p.note}</p>
            </div>
        </Dialog>
    );
}
