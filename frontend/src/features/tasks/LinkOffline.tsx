// Shots made offline in Studio that match my tasks, offered at the top of Tasks (split from TasksPage.tsx, review item 176)
import { useEffect, useState } from 'react';
import { call } from '../../shared/lib/bridge';
import { useAllMoving } from '../../shared/lib/moving';
import { t } from '../../shared/i18n/i18n';
import { toast } from '../../shared/ui/overlay';
import { sendFromStudio } from '../studio/handIn';
import { showError } from '../studio/StudioButtons';

/**
 * After sign-in (studio.matchTasks, asked once per Tasks visit): shots made offline in Studio whose names match tasks of mine,
 * to link to them (studio.link; nothing uploads by itself), and linked shots that passed their check but are not uploaded,
 * to upload now or not: one question for all of them (studio.askedUpload: not asked again for that ZIP)
 */
type Match = { link: { package: string; taskId: string; code: string; state: string }[]; ask: { package: string; taskId: string; code: string; zip: string }[] };
/** The question names this many of them */
const NAMED = 6;
export function LinkOffline({ org }: { org: string }) {
    const [m, setM] = useState<Match | null>(null);
    const [busy, setBusy] = useState('');
    useEffect(() => { void call<Match>('studio.matchTasks').then(setM, () => {}); }, [org]);
    // uploading already, started elsewhere ("Upload all finished", its own row): no question any more
    const moving = useAllMoving();
    const going = m?.ask.filter((x) => moving[x.taskId]?.up).map((x) => x.package).join('\n') || '';
    useEffect(() => {
        if (going && !busy) setM((was) => was && { ...was, ask: was.ask.filter((x) => !going.split('\n').includes(x.package)) });
    }, [going, busy]);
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
    const answer = async (up: boolean) => {
        if (busy) return;
        setBusy('ask');
        const done = new Set<string>();
        for (const x of m.ask) {
            // answered only once the upload has started: one that could not start (or was held back at a question) stays
            try {
                if (up && !(await sendFromStudio(x.taskId, x.package))) continue;
            } catch (e) { showError(e); continue; }
            await call('studio.askedUpload', x.package).catch(() => { /* asked once more next time */ });
            done.add(x.package);
        }
        setM((was) => was && { ...was, ask: was.ask.filter((y) => !done.has(y.package)) });
        setBusy('');
    };
    const n = m.ask.length;
    const codes = m.ask.slice(0, NAMED).map((x) => x.code || x.package).join(', ') + (n > NAMED ? ' …' : '');
    return (
        <>
            {m.link.length > 0 && (
                <div className="dk-banner is-info" role="status">
                    <span>{t('desk.tasks.linkOffline', { n: m.link.length })} <small>{m.link.map((x) => `${x.package} → ${x.code}`).join(', ')}</small></span>
                    <button type="button" className="btn btn-primary" disabled={Boolean(busy)} aria-busy={busy === 'link'} onClick={() => void link()}>{t('desk.tasks.linkOfflineBtn')}</button>
                    <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => setM((was) => was && { ...was, link: [] })}>{t('desk.tasks.later')}</button>
                </div>
            )}
            {n > 0 && (
                <div className="dk-banner is-info" role="status">
                    <span>{n === 1 ? t('desk.tasks.askUpload', { code: codes }) : t('desk.tasks.askUploadMany', { n, codes })}</span>
                    <button type="button" className="btn btn-primary" disabled={Boolean(busy)} aria-busy={busy === 'ask'} onClick={() => void answer(true)}>{n === 1 ? t('desk.tasks.uploadPassedZip') : t('desk.tasks.uploadAllN', { n })}</button>
                    <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => void answer(false)}>{t('desk.tasks.notNow')}</button>
                </div>
            )}
        </>
    );
}
