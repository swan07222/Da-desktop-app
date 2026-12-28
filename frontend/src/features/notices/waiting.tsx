// How many announcements still wait for this person's confirmation (NoticeGate counts them): a line at the top of every screen, in its
// flow so that it covers nothing, and in the number on Notices in the rail
import { t } from '../../shared/i18n/i18n';
import { createStore, useStore } from '../../shared/lib/store';

export const waitingNotices = createStore(0);
export const useWaitingNotices = () => useStore(waitingNotices);

/** path: the screen shown (none over the list itself) */
export function NoticeStrip({ path }: { path: string }) {
    const n = useWaitingNotices();
    if (!n || path.split(/[?#]/)[0] === '/notices') return null;
    return (
        <p className="dk-banner nb-strip" role="status">
            <span>{t('ui.NoticeGate.waiting', { n })}</span>
            <a className="btn btn-small" href="/notices">{t('ui.NoticeGate.openHistory')}</a>
        </p>
    );
}
