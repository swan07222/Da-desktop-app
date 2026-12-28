import { cx } from '../../shared/ui/bits';
import { t } from '../../shared/i18n/i18n';
import { usePlaces } from '../shell/places';

/** Tasks of more than one place: the work groups' shots and each general project, one tab each. Nothing with only one place */
export function PlaceTabs({ here }: { /** the group's or project's id */ here: string }) {
    const { groups, projects } = usePlaces();
    const all = [...groups, ...projects];
    if (!projects.length || (all.length < 2 && all[0]?.id === here)) return null;
    return (
        <nav className="wo-places" aria-label={t('desk.work.place')}>
            {all.map((p) => (
                <a key={p.href} href={p.href} className={cx('wk-tab', p.id === here && 'is-active')} aria-current={p.id === here ? 'page' : undefined}>
                    {p.name}{p.badge ? <span className="wk-count">{p.badge}</span> : null}
                </a>
            ))}
        </nav>
    );
}
