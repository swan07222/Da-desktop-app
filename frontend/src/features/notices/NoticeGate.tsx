import { useEffect, useState } from 'react';
import { getJson, post } from '../../shared/lib/api';
import { on } from '../../shared/lib/bridge';
import { fmtTimeFull } from '../../shared/lib/format';
import { useShared } from '../../shared/lib/hooks';
import { t } from '../../shared/i18n/i18n';
import { useConnected, useLive, usePoll, useReconnect } from '../../shared/lib/live';
import { Dialog } from '../../shared/ui/overlay';
import { NoticeFiles, type NoticeFile } from './NoticeFiles';
import { waitingNotices } from './waiting';

type Item = { id: string; title: string; body: string; at: string; by: string; teams?: string[]; files?: NoticeFile[]; corrected?: string };
/** ack, once: an older site's two lists (to confirm for the group, to read once) */
type Answer = { list?: Item[]; ack?: Item[]; once?: Item[]; waiting?: number };
type Pending = { list: Item[]; waiting: number };
const pendingOf = (x: Answer): Pending => ({ list: x.list || [...(x.ack || []), ...(x.once || [])], waiting: x.waiting || 0 });

// Put off ("Later") for this run of the app: it comes back at the next start (the person still has to confirm it),
// and for another person who signs in here
const later = new Set<string>();
on('signed-out', () => later.clear());

/**
 * Project-group announcements over any page: each person confirms each one for themselves, and it stays in the middle of the
 * screen until they do or put it off. A line at the top of the screens says how many are waiting (waiting.tsx). Mounted once for the whole window
 * (app/PageHost.tsx); the list of all of them is NoticesPage.tsx, the bell's own notices are elsewhere (Bell.tsx).
 */
export function NoticeGate() {
    const { me, path } = useShared();
    const active = Boolean(me && me.active);
    const [p, setP] = useState<Pending | null>(null);
    const [busy, setBusy] = useState(false);
    // the announcement whose confirmation did not reach the site
    const [failed, setFailed] = useState('');
    // drawn again when one is put off (the list itself is kept for the whole run, above)
    const [, setPutOff] = useState(0);
    const putOff = (id: string) => { later.add(id); setPutOff((n) => n + 1); };

    const load = () => getJson<Answer>('/notices/api/pending', { cache: 'no-store' })
        .then((x) => setP(pendingOf(x)))
        .catch(() => { /* the next look tries again */ });

    // biome-ignore lint/correctness/useExhaustiveDependencies: loads when the account becomes active; load is a new function each render
    useEffect(() => { if (active) void load(); }, [active]);
    const waiting = active && p ? p.waiting : 0;
    useEffect(() => { waitingNotices.set(waiting); return () => waitingNotices.set(0); }, [waiting]);
    const page = path.split('?')[0];
    // a new announcement, a correction and a withdrawal come over the live connection: asked for every 15 s only while it is
    // down, and once when it is back. Every 5 minutes besides, for a half-open socket that still reads as connected
    const connected = useConnected();
    usePoll(() => (active ? load() : null), active ? (connected ? 5 * 60_000 : 15_000) : null);
    useReconnect(() => (active ? load() : null));
    useLive('notice', (d) => { if (active && d.announcement) void load(); });

    const agree = async (id: string) => {
        if (busy) return;
        setBusy(true);
        setFailed('');
        try { setP(pendingOf(await post<Answer>(`/notices/${encodeURIComponent(id)}/ack.json`))); } catch { setFailed(id); } finally { setBusy(false); }
    };

    // not over the list the pop-up links to
    if (!active || !p) return null;
    const onList = page === '/notices';
    const item = onList ? undefined : p.list.find((x) => !later.has(x.id));
    return (
        <>
            {item && (
                <Dialog className="nb-gate" labelledBy="nb-gate-title" onClose={() => putOff(item.id)}>
                    <div className="nb-gate-head">
                        <span className="nb-gate-kicker">{t('ui.NoticeGate.kicker')}</span>
                        <h2 id="nb-gate-title">{item.title}</h2>
                        <p className="nb-gate-meta">
                            {fmtTimeFull(item.at)} · {item.by || '—'}{item.corrected ? ` · ${t('ui.NoticeGate.corrected', { at: fmtTimeFull(item.corrected) })}` : ''}{item.teams && item.teams.length ? ` · ${item.teams.join(' · ')}` : ''}
                        </p>
                    </div>
                    <div className="nb-gate-text">{item.body}<NoticeFiles id={item.id} files={item.files} /></div>
                    {failed === item.id && <p className="nb-gate-note" role="alert">{t('ui.NoticeGate.notSaved')}</p>}
                    <div className="nb-gate-foot">
                        <button type="button" className="btn btn-primary nb-gate-main" disabled={busy} onClick={() => void agree(item.id)}>{t('ui.NoticeGate.readIt')}</button>
                        {/* put away first, or the page it opens stays under this window */}
                        <a className="btn" href={`/notices#n-${item.id}`} onClick={() => putOff(item.id)}>{t('ui.NoticeGate.history')}</a>
                        <button type="button" className="btn btn-quiet" onClick={() => putOff(item.id)}>{t('ui.NoticeGate.later')}</button>
                    </div>
                </Dialog>
            )}
        </>
    );
}
