// Shots made offline in Studio that match my tasks, offered at the top of Tasks (split from TasksPage.tsx, review item 176)
import { useEffect, useState } from 'react';
import { call } from '../../shared/lib/bridge';
import { t } from '../../shared/i18n/i18n';
import { toast } from '../../shared/ui/overlay';
import { showError } from '../studio/StudioButtons';

/**
 * After sign-in (studio.matchTasks, asked once per Tasks visit): shots made offline in Studio whose names match tasks of mine,
 * to link to them (studio.link; nothing uploads by itself), and linked shots that passed their check but are not uploaded,
 * to upload now or not (studio.askedUpload: not asked again for that ZIP)
 */
type Match = { link: { package: string; taskId: string; code: string; state: string }[]; ask: { package: string; taskId: string; code: string; zip: string }[] };
export function LinkOffline({ org }: { org: string }) {
    const [m, setM] = useState<Match | null>(null);
    useEffect(() => { void call<Match>('studio.matchTasks').then(setM, () => {}); }, [org]);
    if (!m || (!m.link.length && !m.ask.length)) return null;
    const link = async () => {
        let n = 0;
        for (const x of m.link) { try { await call('studio.link', x.package, x.taskId, x.code); n += 1; } catch (e) { showError(e); } }
        if (n) toast(t('desk.tasks.linked', { n }));
        setM((was) => was && { ...was, link: [] });
    };
    const answer = async (x: Match['ask'][number], up: boolean) => {
        try {
            await call('studio.askedUpload', x.package);
            if (up) await call('work.fromStudio', x.taskId, x.package);
        } catch (e) { showError(e); }
        setM((was) => was && { ...was, ask: was.ask.filter((y) => y.package !== x.package) });
    };
    return (
        <>
            {m.link.length > 0 && (
                <div className="dk-banner is-info" role="status">
                    <span>{t('desk.tasks.linkOffline', { n: m.link.length })} <small>{m.link.map((x) => `${x.package} → ${x.code}`).join(', ')}</small></span>
                    <button type="button" className="btn btn-primary" onClick={() => void link()}>{t('desk.tasks.linkOfflineBtn')}</button>
                    <button type="button" className="btn" onClick={() => setM((was) => was && { ...was, link: [] })}>{t('desk.tasks.later')}</button>
                </div>
            )}
            {m.ask.map((x) => (
                <div key={x.package} className="dk-banner is-info" role="status">
                    <span>{t('desk.tasks.askUpload', { code: x.code || x.package })}</span>
                    <button type="button" className="btn btn-primary" onClick={() => void answer(x, true)}>{t('desk.tasks.uploadPassedZip')}</button>
                    <button type="button" className="btn" onClick={() => void answer(x, false)}>{t('desk.tasks.notNow')}</button>
                </div>
            ))}
        </>
    );
}
