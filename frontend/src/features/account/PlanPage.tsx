// My plan (the site's /plan): how many tasks I mean to finish each day of this week and the next; dispatch sees everyone's totals
import { useDraft } from '../../shared/lib/formDraft';
import { fmtTimeFull, monthDay } from '../../shared/lib/format';
import { t } from '../../shared/i18n/i18n';
import { cx, Flash } from '../../shared/ui/bits';
import { Form, Submit } from '../../shared/ui/form';
import { Shell } from '../shell/Shell';

type Day = { day: string; value: number | null; locked: boolean };
type Props = { weeks: { id: 'this' | 'next'; days: Day[] }[]; today: string; updatedAt: string; flash: '' | 'saved' | 'locked' | 'invalid'; invalidDays: string[] };
const MAX = 999;

/** A typed number the site takes: empty (not told), or whole and 0…MAX */
export const okNumber = (typed: string) => { const s = typed.trim(); return s === '' || (/^\d+$/.test(s) && Number(s) <= MAX); };

export default function PlanPage({ weeks, today, updatedAt, flash, invalidDays }: Props) {
    // only what differs from the site's numbers is a draft: it outlives the page until the site took it
    const [draft, setDraft, clearDraft] = useDraft<Record<string, string>>('plan', {});
    const days = weeks.flatMap((w) => w.days);
    const saved = Object.fromEntries(days.map((d) => [d.day, d.value === null ? '' : String(d.value)]));
    const typed: Record<string, string> = { ...saved, ...draft };
    const type = (day: string, v: string) => setDraft((was) => {
        const next = Object.fromEntries(Object.entries({ ...was, [day]: v }).filter(([d]) => d in saved)); // (days of weeks gone by go)
        if (next[day] === saved[day]) delete next[day];
        return next;
    });
    const unsaved = days.some((d) => !d.locked && typed[d.day] !== saved[d.day]);
    const names = t('common.weekdays').split(',');
    // the total follows what is typed; locked days count as saved; a number the site would refuse is left out (and its field is marked)
    const bad = (d: Day) => !d.locked && !okNumber(typed[d.day] ?? '');
    const count = (d: Day) => (d.locked ? Number(d.value) || 0 : bad(d) ? 0 : Number(typed[d.day]) || 0);
    return (
        <Shell>
            <main id="main" className="dk-main">
                <header className="dk-head"><div><h1>{t('page.plan.myPlan')}</h1><p className="dk-note">{t('page.plan.tellDispatchHowManyShots')}</p></div></header>
                <Flash ok={flash === 'saved' ? t('page.plan.planSaved') : ''} err={flash === 'locked' ? t('page.plan.todayAndEarlierCantBe') : flash === 'invalid' ? t('page.plan.notSavedInvalid', { days: invalidDays.map(monthDay).join(', '), max: MAX }) : ''} />
                <Form action="/plan" after={(p) => { if (p?.props.flash === 'saved') clearDraft(); }}>
                    {weeks.map((week) => (
                        <section key={week.id} className="pl-week">
                            <h2 className="st-h2">{t(week.id === 'next' ? 'page.plan.nextWeek' : 'common.thisWeek')} · {monthDay(week.days[0].day)} – {monthDay(week.days[week.days.length - 1].day)}</h2>
                            <div className="pl-days">
                                {week.days.map((d, i) => (
                                    // biome-ignore lint/a11y/noLabelWithoutControl: the day's field is inside unless the day is locked
                                    <label key={d.day} className={cx('pl-day', d.locked && 'is-locked', d.day === today && 'is-today')}>
                                        <span className="pl-dname">{names[i]}<small>{monthDay(d.day)}{d.day === today && ` · ${t('page.plan.today')}`}</small></span>
                                        {d.locked ? <b className="pl-locked" title={t('page.plan.lockedCantBeChanged')}>{d.value ?? '—'}</b>
                                            : <input type="number" name={`d_${d.day}`} value={typed[d.day] ?? ''} onChange={(e) => { type(d.day, e.target.value); }}
                                                onFocus={(e) => e.currentTarget.select()} min={0} max={MAX} step={1} aria-invalid={bad(d) || undefined} />}
                                    </label>
                                ))}
                            </div>
                            <p className="pl-total">{t('common.total')} {t('common.nTasks', { n: week.days.reduce((n, d) => n + count(d), 0) })}</p>
                            {week.days.some(bad) && <p className="pl-bad" role="alert">{t('page.plan.outOfRange', { max: MAX })}</p>}
                        </section>
                    ))}
                    <div className="pl-save">
                        <Submit className="btn btn-primary">{t('page.plan.savePlan')}</Submit>
                        {unsaved && <span className="dk-note" role="status">{t('page.plan.notSavedYet')}</span>}
                        {updatedAt && <span className="dk-note">{t('page.plan.lastSaved')}{fmtTimeFull(updatedAt)}</span>}
                    </div>
                </Form>
            </main>
        </Shell>
    );
}
