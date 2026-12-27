import { useEffect, useState } from 'react';
import { getJson, post } from '../../shared/lib/api';
import { on } from '../../shared/lib/bridge';
import { fmtTimeFull } from '../../shared/lib/format';
import { useShared } from '../../shared/lib/hooks';
import { t } from '../../shared/i18n/i18n';
import { useConnected, useLive, usePoll, useReconnect } from '../../shared/lib/live';
import { Dialog } from '../../shared/ui/overlay';

type Item = { id: string; title: string; body: string; at: string; by: string; teams?: string[] };
type Pending = { ack: Item[]; once: Item[]; waiting: number };

// Put off ("Later") for this run of the app: it comes back at the next start (the leader still has to confirm it for the group),
// and for another person who signs in here
const later = new Set<string>();
on('signed-out', () => later.clear());

/**
 * Project-group announcements over any page: one the person's group has to confirm stays in the middle of the screen until
 * its leader (or co-admin) confirms it; one they only have to read shows once. The standing banner says how many are waiting
 * for the group. Mounted once for the whole tab (core/App.tsx); the bell's own notices are elsewhere (ui/Bell.tsx).
 */
export function NoticeGate() {
    const { me, path } = useShared();
    const active = Boolean(me && me.active);
    const [p, setP] = useState<Pending | null>(null);
    const [busy, setBusy] = useState(false);
    // drawn again when one is put off (the list itself is kept for the whole run, above)
    const [, setPutOff] = useState(0);
    const putOff = (id: string) => { later.add(id); setPutOff((n) => n + 1); };

    const load = () => getJson<Pending>('/notices/api/pending', { cache: 'no-store' })
        .then((x) => setP({ ack: x.ack || [], once: x.once || [], waiting: x.waiting || 0 }))
        .catch(() => { /* the next look tries again */ });

    // biome-ignore lint/correctness/useExhaustiveDependencies: loads when the account becomes active; load is a new function each render
    useEffect(() => { if (active) void load(); }, [active]);
    const page = path.split('?')[0];
    // a new announcement comes over the live connection; asked for every 15 s only while it is down. A group leader's
    // confirmation and a withdrawal are not pushed (backend notices/routes/board.js): asked for every 20 s meanwhile (also
    // the fallback for a half-open socket that still reads as connected: the server's heartbeat is not visible to the page)
    const connected = useConnected();
    usePoll(() => (active ? load() : null), active ? (connected ? 20_000 : 15_000) : null);
    useReconnect(() => (active ? load() : null));
    useLive('notice', (d) => { if (active && d.announcement) void load(); });

    const act = async (url: string) => {
        if (busy) return;
        setBusy(true);
        try {
            const next = await post<Pending & { ok: boolean }>(url);
            setP({ ack: next.ack || [], once: next.once || [], waiting: next.waiting || 0 });
        } catch { /* the next look tries again */ } finally { setBusy(false); }
    };

    // not over the list the pop-up links to
    if (!active || !p) return null;
    const onList = page === '/notices';
    const must = onList ? undefined : p.ack.find((x) => !later.has(x.id));
    const item = onList ? undefined : must || p.once.find((x) => !later.has(x.id));
    return (
        <>
            {p.waiting > 0 && (
                <a className="nb-banner" href="/notices" aria-live="polite">
                    <strong>{t('ui.NoticeGate.waiting', { n: p.waiting })}</strong>
                    <span>{t('ui.NoticeGate.openHistory')}</span>
                </a>
            )}
            {item && (
                <Dialog className="nb-gate" labelledBy="nb-gate-title" onClose={() => {
                    if (!must) void act(`/notices/${item.id}/seen`);
                    else putOff(item.id);
                }}>
                    <div className="nb-gate-head">
                        <span className="nb-gate-kicker">{t('ui.NoticeGate.kicker')}</span>
                        <h2 id="nb-gate-title">{item.title}</h2>
                        <p className="nb-gate-meta">
                            {fmtTimeFull(item.at)} · {item.by || '—'}{item.teams && item.teams.length ? ` · ${item.teams.join(' · ')}` : ''}
                        </p>
                    </div>
                    <div className="nb-gate-text">{item.body}</div>
                    <div className="nb-gate-foot">
                        {must
                            ? <button type="button" className="btn btn-primary nb-gate-main" disabled={busy} onClick={() => void act(`/notices/${item.id}/ack.json`)}>{t('ui.NoticeGate.confirm')}</button>
                            : <button type="button" className="btn btn-primary nb-gate-main" disabled={busy} onClick={() => void act(`/notices/${item.id}/seen`)}>{t('ui.NoticeGate.readIt')}</button>}
                        {/* put away first, or the page it opens stays under this window */}
                        <a className="btn" href={`/notices#n-${item.id}`} onClick={() => { if (must) putOff(item.id); else void act(`/notices/${item.id}/seen`); }}>{t('ui.NoticeGate.history')}</a>
                        {must && <button type="button" className="btn btn-quiet" onClick={() => putOff(item.id)}>{t('ui.NoticeGate.later')}</button>}
                        {must && <span className="nb-gate-note">{t('ui.NoticeGate.forYourGroup')}</span>}
                    </div>
                </Dialog>
            )}
        </>
    );
}
