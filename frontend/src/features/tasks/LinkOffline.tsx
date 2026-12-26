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
    const [busy, setBusy] = useState('');
    useEffect(() => { void call<Match>('studio.matchTasks').then(setM, () => {}); }, [org]);
    if (!m || (!m.link.length && !m.ask.length)) return null;
    const link = async () => {
        if (busy) return;
        setBusy('link');
        const done = new Set<string>();
        for (const x of m.link) { try { await call('studio.link', x.package, x.taskId, x.code); done.add(x.package); } catch (e) { showError(e); } }
        if (done.size) toast(t('desk.tasks.linked', { n: done.size }));
        // one that could not be linked stays, to try again
        setM((was) => was && { ...was, link: was.link.filter((x) => !done.has(x.package)) });
        setBusy('');
    };
    const answer = async (x: Match['ask'][number], up: boolean) => {
        if (busy) return;
        setBusy(x.package);
        // answered only once the upload has started: one that could not start is offered again
        try {
            if (up) await call('work.fromStudio', x.taskId, x.package);
        } catch (e) { showError(e); setBusy(''); return; }
        await call('studio.askedUpload', x.package).catch(() => { /* asked once more next time */ });
        setBusy('');
        setM((was) => was && { ...was, ask: was.ask.filter((y) => y.package !== x.package) });
    };
    return (
        <>
            {m.link.length > 0 && (
                <div className="dk-banner is-info" role="status">
                    <span>{t('desk.tasks.linkOffline', { n: m.link.length })} <small>{m.link.map((x) => `${x.package} → ${x.code}`).join(', ')}</small></span>
                    <button type="button" className="btn btn-primary" disabled={Boolean(busy)} aria-busy={busy === 'link'} onClick={() => void link()}>{t('desk.tasks.linkOfflineBtn')}</button>
                    <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => setM((was) => was && { ...was, link: [] })}>{t('desk.tasks.later')}</button>
                </div>
            )}
            {m.ask.map((x) => (
                <div key={x.package} className="dk-banner is-info" role="status">
                    <span>{t('desk.tasks.askUpload', { code: x.code || x.package })}</span>
                    <button type="button" className="btn btn-primary" disabled={Boolean(busy)} aria-busy={busy === x.package} onClick={() => void answer(x, true)}>{t('desk.tasks.uploadPassedZip')}</button>
                    <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => void answer(x, false)}>{t('desk.tasks.notNow')}</button>
                </div>
            ))}
        </>
    );
}
