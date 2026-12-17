/** The parts of the workbench page around the list (pages/org-work.tsx): the project bar, the short guide, my shots, empty tabs, the preview */
import { useEffect, useRef, useState } from 'react';
import { t } from '../../core/i18n';
import { fmtTime } from '../../core/format';
import { useClock } from '../../core/hooks';
import { cx } from '../../ui/bits';
import { Dialog } from '../../ui/overlay';
import type { Head } from './parts';
import { leftText, type RowData } from './Row';

export type Tab = RowData['state'];
/** my open shots against the limit (max 0: no limit), fixes waiting, and the nearest clocks in ms (backend/src/app/pages/org-work.js) */
export type Mine = { open: number; max: number; fixes: number; releaseAt: number | null; halfPayAt: number | null; fixAt: number | null };
type TabProps = { tab: Tab; tabs: Head['tabs'] };
export type Preview = { src: string; title: string; note: string; at?: number };

/**
 * 项目栏（A 层）：先选项目，再看这个项目的作业台；选“全部项目”就是整组（和以前一样）。
 * 只有一个项目可挑时不显示——没有可选的。数字是当前标签页里该项目的镜头数。
 */
export function ProjectBar({ org, tab, tabs, production, nav, total }: TabProps & { org: Head['org']; production: string; nav: { id: string; title: string; n: number }[]; total: number }) {
    if (nav.length < 2) return null;
    // 切换项目留在当前标签页：标签页地址去掉查询串，再接上项目
    const path = tabs.find((x) => x.key === tab)?.href.split('?')[0] || `/${org.id}/work`;
    const href = (id: string) => (id ? `${path}?production=${encodeURIComponent(id)}` : path);
    const chip = (id: string, text: string, n: number) => (
        <a key={id || 'all'} className={cx('wk-project', production === id && 'is-active')} href={href(id)} aria-current={production === id ? 'page' : undefined}>
            {text} <span className="wk-count">{n}</span>
        </a>
    );
    return (
        <nav className="wk-projects" aria-label={t('page.org-work.chooseProject')}>
            <span className="wk-projects-label">{t('common.project')}</span>
            {chip('', t('page.org-work.allProjects'), total)}
            {nav.map((p) => chip(p.id, p.title, p.n))}
        </nav>
    );
}

/** The short guide can be closed (remembered on this computer). Closed at first: the full guide is in the menu. */
export function useGuide(org: string, on: boolean): [boolean, (show: boolean) => void] {
    const key = `m3d.guide.${org}`;
    const [show, set] = useState(() => { try { return on && localStorage.getItem(key) === 'shown'; } catch { return false; } });
    return [show, (next) => {
        set(next);
        try { localStorage.setItem(key, next ? 'shown' : 'hidden'); } catch { /* private window */ }
    }];
}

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
                <button type="button" className="btn btn-quiet btn-icon js-guide-close" aria-label={t('page.org-work.hideThisGuide')} title={t('page.org-work.hideThisGuide')} onClick={onClose}>✕</button>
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

/** On "To do": how many shots I hold against the limit, and the nearest clock of each kind */
export function MyShots({ tab, member, mine, tabs }: TabProps & { member: boolean; mine: Mine | null }) {
    const now = useClock();
    if (tab !== 'todo' || !member || !mine || (!mine.open && !mine.fixes)) return null;
    const fix = tabs.find((x) => x.key === 'fix');
    const soon = (ms: number | null) => ms !== null && ms - now < 30 * 60000;
    const left = (ms: number) => (ms > now ? leftText(ms - now) : t('page.org-work.myShotsNow'));
    return (
        <section className="wk-mine" aria-label={t('page.org-work.myShots')}>
            <b className={cx('wk-mine-n', mine.max > 0 && mine.open >= mine.max && 'is-full')}>
                {mine.max > 0 ? t('page.org-work.myShotsOpenOf', { n: mine.open, max: mine.max }) : t('page.org-work.myShotsOpen', { n: mine.open })}
            </b>
            {/* clock times with the time left; full pay first, the release second (12-10 review, item 29) */}
            {mine.halfPayAt !== null && mine.halfPayAt > now && (
                <span className={cx(soon(mine.halfPayAt) && 'is-late')}>{t('page.org-work.myShotsFullPayAt', { time: fmtTimeBj(mine.halfPayAt), left: left(mine.halfPayAt) })}</span>
            )}
            {mine.releaseAt !== null && (
                <span className={cx(soon(mine.releaseAt) && 'is-late')}>{t('page.org-work.myShotsReleaseAt', { time: fmtTimeBj(mine.releaseAt), left: left(mine.releaseAt) })}</span>
            )}
            {mine.fixes > 0 && (
                <a className={cx(soon(mine.fixAt) && 'is-late')} href={fix?.href}>
                    {/* the clock time with the time left, like the full-pay and release lines; one already past says when it was due */}
                    {mine.fixAt === null ? t('page.org-work.myShotsFixesNoClock', { n: mine.fixes })
                        : mine.fixAt > now ? t('page.org-work.myShotsFixes', { n: mine.fixes, time: fmtTimeBj(mine.fixAt), left: left(mine.fixAt) })
                        : t('page.org-work.myShotsFixesPast', { n: mine.fixes, time: fmtTimeBj(mine.fixAt) })}
                </a>
            )}
        </section>
    );
}
const fmtTimeBj = (ms: number) => `${fmtTime(ms)} ${t('workbench.Row.beijingTime')}`;

/** On "To do" while shots wait in "Needs fix": fixes come first, so the way there is the first thing on the page */
export function FixesFirst({ tab, tabs, member }: TabProps & { member: boolean }) {
    const fix = tabs.find((x) => x.key === 'fix');
    if (tab !== 'todo' || !member || !fix || fix.n <= 0) return null;
    return (
        <a className="wk-overdue-bar wk-fix-first" href={fix.href} aria-live="polite">
            {t('page.org-work.fixesWaiting', { n: fix.n })} <b>{t('page.org-work.openNeedsFix', { n: fix.n })} →</b>
        </a>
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
                    <button type="button" className="og-modal-close" aria-label={t('page.org-work.closePreview')} onClick={onClose}>✕</button>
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
