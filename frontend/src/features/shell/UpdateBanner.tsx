// The app's own update as the window sees it (backend/updates/updates.js): the banner over every screen, and the words Settings
// uses too. "Restart now" never fails without a word: the update goes in, says what it waits for (Studio, a call, a transfer, a
// message on its way) or says why it could not start. Before the app restarts by itself, the banner counts down.
import { useEffect, useMemo, useState } from 'react';
import { call, on, type UpdateStatus } from '../../shared/lib/bridge';
import { errorText } from '../../shared/lib/errorText';
import { toast } from '../../shared/ui/overlay';
import { Ic } from '../../shared/ui/bits';
import { said, w } from '../../shared/i18n/words';

/** Where the update stands, kept up to date; the second one sets it from an answer (Check for updates) */
export function useUpdate() {
    const [u, setU] = useState<UpdateStatus | null>(null);
    useEffect(() => {
        let told = false;
        void call<{ update: UpdateStatus | null }>('app.info').then((i) => { if (!told) setU(i?.update || null); }).catch(() => {});
        const off = on('update', (x) => { told = true; setU(x); });
        return () => { told = true; off(); };
    }, []);
    return [u, setU] as const;
}

/** Whole seconds until then, each second anew (0 when nothing is counted) */
export function useSecondsTo(at: number) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!at) return;
        setNow(Date.now());
        const id = setInterval(() => setNow(Date.now()), 500);
        return () => clearInterval(id);
    }, [at]);
    return at ? Math.max(0, Math.ceil((at - now) / 1000)) : 0;
}

/** Somebody asked for the restart (or the site needs it) and it has not happened yet */
export const updateAsked = (u: UpdateStatus) => u.state === 'ready' && Boolean(u.waiting || u.restartAt);
/** What a ready update counts down to, waits for, or could not do ('' for none of these) */
export function updateSays(u: UpdateStatus, seconds: number) {
    const t = w();
    if (u.restartAt) return t.updateCountdown(u.latest?.version || '', seconds);
    if (u.waiting) return [u.required ? t.updateNeeded : '', t.updateWaits[u.waiting]].filter(Boolean).join(' ');
    return said(u.says) || (u.missed ? t.updateMissed(u.missed) : '');
}
export const restartNow = () => { void call('app.installUpdate').catch((e) => toast.error(errorText(e))); };
/** The update that did not go in, once more: restarted for when it is there, else fetched first (the banner then offers the restart) */
export const updateAgain = (u: UpdateStatus) => {
    if (u.state === 'ready') restartNow(); else void call('app.checkUpdate').catch((e) => toast.error(errorText(e)));
};
/** The site's page with the installer, in the browser */
export const updateByHand = () => { void call('app.openExternal', '/app').catch((e) => toast.error(errorText(e))); };
export const notNow = () => { void call('app.installUpdate', 'later').catch((e) => toast.error(errorText(e))); };

/** onlyWhenAsked: signed out, where the rest is in Settings: only what is about to happen to the window, and an update that did not go in */
export function UpdateBanner({ onlyWhenAsked = false }: { onlyWhenAsked?: boolean }) {
    const t = w();
    const [u] = useUpdate();
    const [later, setLater] = useState('');
    const seconds = useSecondsTo(u?.restartAt || 0);
    // biome-ignore lint/correctness/useExhaustiveDependencies: the seconds there were when the countdown began
    const first = useMemo(() => (u?.restartAt ? Math.max(0, Math.ceil((u.restartAt - Date.now()) / 1000)) : 0), [u?.restartAt]);
    const v = u?.latest?.version || u?.missed || '';
    if (!u || !v || (onlyWhenAsked && !updateAsked(u) && !u.missed)) return null;
    if (u.state === 'downloading') {
        return <p className="dk-banner dk-update" role="status"><Ic name="download" /><span>{[said(u.says), t.updateDownloading(v, u.percent)].filter(Boolean).join(' ')}</span><progress aria-label={t.updates} max={100} value={u.percent} /></p>;
    }
    const asked = updateAsked(u);
    if (u.missed && !asked && u.state !== 'checking') {
        if (later === v) return null;
        return (
            <div className="dk-banner dk-update">
                <span role="status">{(u.state === 'error' && said(u.says)) || updateSays(u, 0)}</span>
                <button type="button" className="btn btn-primary btn-small" onClick={() => updateAgain(u)}>{t.updateTryAgain}</button>
                <button type="button" className="btn btn-small" onClick={updateByHand}>{t.updateByHand}</button>
                <button type="button" className="btn btn-small" onClick={() => setLater(v)}>{t.updateLater}</button>
            </div>
        );
    }
    if (u.state !== 'ready' || (later === v && !asked && !u.says)) return null;
    const text = updateSays(u, seconds) || (u.latest?.downgrade ? t.updateOlderBanner : t.updateReadyBanner)(v);
    return (
        <div className="dk-banner dk-update" data-update-waits={u.waiting || (u.restartAt ? 'restart' : '')}>
            {/* read out once, not every second */}
            {u.restartAt ? <><span className="sr-only" role="alert">{t.updateCountdown(v, first)}</span><span aria-hidden="true">{text}</span></> : <span role="status">{text}</span>}
            {!u.waiting && <button type="button" className="btn btn-primary btn-small" onClick={restartNow}>{t.updateRestartNow}</button>}
            {!u.required && <button type="button" className="btn btn-small" onClick={() => { setLater(v); if (asked) notNow(); }}>{asked ? t.updateNotNow : t.updateLater}</button>}
        </div>
    );
}
