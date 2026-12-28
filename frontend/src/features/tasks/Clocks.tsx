import { fmtDue } from '../../shared/lib/format';
import { useClock } from '../../shared/lib/hooks';
import { t } from '../../shared/i18n/i18n';
import { cx, Ic } from '../../shared/ui/bits';
import { nextReminder, SOON_MS, useClocks, type Reminder } from './deadlines';
import { isOverdue, leftText } from './rowText';
import type { RowData } from './rowTypes';

const until = (at: number, now: number) => ({ time: fmtDue(at), left: at > now ? leftText(at - now) : t('page.org-work.myShotsNow') });

/** What runs against me in this group, over the task list: my fixes and shots past full pay first, then the nearest clocks. Nothing to say: nothing drawn */
export function MyClocks({ org, todo, openFixes, openTodo }: { org: string; todo: RowData[]; openFixes: () => void; openTodo: () => void }) {
    const now = useClock();
    const mine = useClocks()[org];
    if (!mine) return null;
    const { fixes, fixAt, halfPayAt, releaseAt } = mine;
    const overdue = todo.filter((r) => isOverdue(r, now)).length;
    const soon = (at: number) => at - now < SOON_MS;
    const lines: { key: string; text: string; late: boolean; go?: () => void }[] = [];
    if (fixes > 0) {
        const text = fixAt === null ? t('page.org-work.myShotsFixesNoClock', { n: fixes })
            : t(fixAt > now ? 'page.org-work.myShotsFixes' : 'page.org-work.myShotsFixesPast', { n: fixes, ...until(fixAt, now) });
        lines.push({ key: 'fix', text, late: fixAt !== null && soon(fixAt), go: openFixes });
    }
    if (overdue > 0) lines.push({ key: 'over', text: t('page.org-work.ofYourShotsWereTaken', { overdueCount: overdue }), late: true, go: openTodo });
    if (halfPayAt !== null && halfPayAt > now) lines.push({ key: 'pay', text: t('page.org-work.myShotsFullPayAt', until(halfPayAt, now)), late: soon(halfPayAt) });
    if (releaseAt !== null) lines.push({ key: 'end', text: t('page.org-work.myShotsReleaseAt', until(releaseAt, now)), late: soon(releaseAt) });
    if (!lines.length) return null;
    return (
        <section className={cx('wk-clocks', lines.some((x) => x.late) && 'is-late')} aria-label={t('page.org-work.myShots')}>
            <Ic name="clock" />
            <ul>
                {lines.map((x) => <li key={x.key} className={cx(x.late && 'is-late')}>{x.go ? <button type="button" className="dk-link" onClick={x.go}>{x.text}</button> : x.text}</li>)}
            </ul>
        </section>
    );
}

const WORDS: Record<Reminder['kind'], string> = { fixAt: 'page.org-work.myShotsFixes', releaseAt: 'page.org-work.myShotsReleaseAt', halfPayAt: 'page.org-work.myShotsFullPayAt' };
/** On every other screen: the deadline of mine that comes within half an hour, with the way to it. here: the group whose tasks are on the screen (it says so itself) */
export function DeadlineNote({ here }: { here: string }) {
    const now = useClock();
    const clocks = useClocks();
    const next = nextReminder(clocks, now);
    if (!next || next.org === here) return null;
    return (
        <p className="dk-banner" role="status">
            <Ic name="clock" /><b>{t('desk.tasks.dueSoon')}</b>
            <a href={`/${encodeURIComponent(next.org)}/work${next.kind === 'fixAt' ? '/fix' : ''}`}>{t(WORDS[next.kind], { n: clocks[next.org]?.fixes || 0, ...until(next.at, now) })}</a>
        </p>
    );
}
