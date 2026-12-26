// The app's settings, in the site's account-page look, in two parts (2026-12-17 simplification, review E 83-87):
//   Basic: language, light or dark, notifications, translating messages, start with Windows (off unless chosen), the account
//     with Sign out, the version and Check for updates (signed out, that is the only thing that goes online).
//   Advanced (folded): the name of this PC (for USB hand-ins), the site address (when the build has none), error reports, going
//     back an app version, Studio's version / update / going back, what the team leader sees, Open website.
// Signed out: language, look, start with Windows, the version; Advanced has only the PC name and the site address.
import { FestivalBanner } from '../../shared/ui/FestivalBanner';
import { useEffect, useState } from 'react';
import { call, on, type AppInfo, type UpdateStatus } from '../../shared/lib/bridge';
import { getLang } from '../../shared/i18n/i18n';
import { confirm, toast } from '../../shared/ui/overlay';
import { Loading } from '../../shared/ui/ScreenState';
import { Ic } from '../../shared/ui/bits';
import { openOutside } from '../../app/router';
import { errorText } from '../../shared/lib/errorText';
import { useStore } from '../../shared/lib/store';
import { account, changeLang, signOutAsk } from '../session/session';
import { setTheme, theme, type Theme } from './theme';
import { autoTranslate, setAutoTranslate } from '../chat/Translate';
import { w } from '../../shared/i18n/words';

function updateText(u: UpdateStatus | null) {
    const t = w();
    if (!u) return '';
    switch (u.state) {
        case 'checking': return t.checking;
        case 'none': return t.upToDate;
        case 'available': return u.latest?.declined ? t.updateDeclined(u.latest.version) : u.latest?.version || '';
        case 'downloading': return `${u.latest?.version || ''} ${Math.round(u.percent || 0)}%`.trim();
        case 'ready': return (u.latest?.downgrade ? t.updateOlder : t.updateReady)(u.latest?.version || '');
        case 'error': return `${t.updateError}${u.error ? `: ${errorText({ message: u.error })}` : ''}`;
        default: return '';
    }
}

/** A newer Ybtianke Studio from the site (signed in): checked on asking, installed when Studio is closed */
function StudioUpdate() {
    const t = w();
    const [s, setS] = useState<{ current: string; latest: { version: string; size: number } | null; available: boolean } | null>(null);
    const [busy, setBusy] = useState(false);
    const check = async () => {
        setBusy(true);
        try { setS(await call('studio.updateCheck')); } catch (e) { toast.error(errorText(e)); } finally { setBusy(false); }
    };
    const install = async () => {
        setBusy(true);
        try {
            const out = await call<{ updated: boolean; version?: string }>('studio.updateFromSite');
            toast(out.updated ? t.studioUpdated(out.version || '') : t.studioUpToDate);
            await check();
        } catch (e) { toast.error(errorText(e)); } finally { setBusy(false); }
    };
    return (
        <div className="dk-row">
            <span>{t.studioVersion} {s?.current || ''}<br /><small className="dk-muted">{s ? (s.available && s.latest ? t.studioNew(s.latest.version) : t.studioUpToDate) : ''}</small></span>
            {s?.available
                ? <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void install()}>{t.studioInstall}</button>
                : <button type="button" className="btn" disabled={busy} onClick={() => void check()}>{t.checkUpdates}</button>}
        </div>
    );
}

type HistoryRow = {
    id: string; at: number; kind: 'down' | 'up'; name: string; total: number; pkg?: string; taskId?: string;
    state: 'done' | 'failed' | 'stopped' | 'interrupted';
};

function TransferHistory() {
    const t = w();
    const [rows, setRows] = useState<HistoryRow[]>([]);
    const [busy, setBusy] = useState(false);
    const [open, setOpen] = useState(false);
    const fail = (e: unknown) => toast.error(errorText(e));
    const load = (clear = false) => call<HistoryRow[]>('transfer.history', clear).then(setRows).catch(fail);
    useEffect(() => {
        if (!open) return;
        void load();
        return on('transfer', x => {
            if (['done', 'stopped', 'failed'].includes(x.state)) void load();
        });
    }, [open]);
    // an interrupted transfer is resumed from its row: asked first when clearing takes such rows away
    const clear = async () => {
        const cut = rows.filter((x) => x.state === 'interrupted').length;
        if (cut && !(await confirm(t.clearInterrupted(cut), { ok: t.clearHistory, danger: true }))) return;
        await load(true);
    };
    const recover = async (row: HistoryRow) => {
        if (busy) return;
        setBusy(true);
        try {
            if (row.kind === 'up' && !(await confirm(t.resumeUpload + ' ' + row.name, { ok: t.resumeFile }))) return;
            await call('transfer.recover', row.id);
            await load();
        } catch (e) { fail(e); } finally { setBusy(false); }
    };
    const labels = { done: t.transferred, failed: t.failedTransfer, stopped: t.stoppedTransfer, interrupted: t.interruptedTransfer };
    return <details className="ac-card dk-advanced" onToggle={e => setOpen(e.currentTarget.open)}>
        <summary className="dk-h2">{t.transferHistory}</summary>
        <div className="dk-row">
            <small className="dk-muted">{rows.length ? t.recentTransfers : t.noTransfers}</small>
            {!!rows.length && <button className="btn btn-small" disabled={busy} onClick={() => void clear()}>{t.clearHistory}</button>}
        </div>
        <div style={{ maxHeight: '40vh', overflowY: 'auto' }}>{rows.map(row =>
            <div key={row.id} className="dk-row">
                <span style={{ overflowWrap: 'anywhere', minWidth: 0 }}>{row.kind === 'up' ? '↑' : '↓'} {row.name}<br />
                    <small className="dk-muted">{labels[row.state]} · {new Date(row.at).toLocaleString(getLang())}{row.total > 0 ? ' · ' + (row.total / 1048576).toFixed(1) + ' MB' : ''}</small>
                </span>
                {row.state === 'interrupted' && <button className="btn btn-small" disabled={busy} onClick={() => void recover(row)}>
                    {row.kind === 'up' && !row.pkg ? t.chooseTransfer : t.resumeFile}
                </button>}
            </div>)}
        </div>
    </details>;
}

export function SettingsPage({ signedIn }: { signedIn: boolean }) {
    const t = w();
    const [loadError, setLoadError] = useState('');
    const [attempt, setAttempt] = useState(0);
    const [info, setInfo] = useState<AppInfo | null>(null);
    const [update, setUpdate] = useState<UpdateStatus | null>(null);
    const [busy, setBusy] = useState(false);
    const [site, setSite] = useState('');
    const [pc, setPc] = useState('');
    useEffect(() => {
        void call<AppInfo>('app.info').then((i) => { setInfo(i); setUpdate(i.update); setSite(i.site); if (i.pcName !== undefined) setPc(i.pcName); })
            .catch((e) => setLoadError(errorText(e)));
    }, [attempt]);
    useEffect(() => on('update', (u: UpdateStatus) => setUpdate(u)), []);
    const fail = (e: unknown) => toast.error(errorText(e));
    const check = async () => {
        setBusy(true);
        try { const u = await call<UpdateStatus | null>('app.checkUpdate'); if (u) setUpdate(u); } catch (e) { fail(e); } finally { setBusy(false); }
    };
    const set = async (channel: 'app.setNotify' | 'app.setStartAtLogin', key: 'notify' | 'startAtLogin', v: boolean) => {
        try { const out = await call<boolean>(channel, v); setInfo((i) => (i ? { ...i, [key]: out } : i)); } catch (e) { fail(e); }
    };
    const saveSite = async () => {
        try { const out = await call<{ site: string }>('app.setSite', site); setSite(out.site); toast(t.saved); } catch (e) { fail(e); }
    };
    const th = useStore(theme);
    const auto = useStore(autoTranslate);
    const savePc = async () => {
        const name = pc.trim().slice(0, 60);
        try { await call('app.setPcName', name); toast(t.saved); } catch (e) { toast.error(errorText(e)); }
    };
    const goBack = async () => {
        if (!(await confirm(t.goBackAppHint, { ok: t.goBackAppBtn, danger: true }))) return;
        try {
            const out = await call<{ version?: string } | null>('app.goBack');
            if (!out?.version) toast(t.noPrevious);
        } catch (e) { toast.error(errorText(e)); }
    };
    const studioBack = async () => {
        if (!(await confirm(t.studioGoBackHint, { ok: t.goBackAppBtn, danger: true }))) return;
        try {
            const out = await call<{ ok: boolean; lines?: string[]; cancelled?: boolean }>('studio.goBack');
            if (out && !out.cancelled) (out.ok ? toast : toast.error)((out.lines || []).slice(-1)[0] || (out.ok ? t.saved : t.loadFailed));
        } catch (e) { toast.error(errorText(e)); }
    };
    if (!info) return (
        <main id="main" className="ac-main dk-settings">
            <h1>{t.settings}</h1>
            {loadError ? <div className="dk-banner is-bad" role="alert">{loadError}
                <button type="button" className="btn" onClick={() => { setLoadError(''); setAttempt(attempt + 1); }}>{t.retry}</button>
            </div> : <Loading />}
        </main>
    );
    const me = signedIn ? account() : null;
    return (
        <main id="main" className="ac-main dk-settings">
            <FestivalBanner lang={getLang()} />
            <h1>{t.settings}</h1>
            {/* Basic: what people change; signed out only the language, the look, starting with Windows and the version */}
            <section className="ac-card">
                <h2><Ic name="sliders" />{t.preferences}</h2>
                <div className="dk-row">
                    <span>{t.language}</span>
                    <select value={getLang()} onChange={(e) => void changeLang(e.target.value === 'en' ? 'en' : 'zh')} aria-label={t.language}>
                        <option value="zh">中文</option>
                        <option value="en">English</option>
                    </select>
                </div>
                <div className="dk-row">
                    <span>{t.theme}</span>
                    <select value={th} onChange={(e) => setTheme(e.target.value as Theme)} aria-label={t.theme}>
                        <option value="system">{t.themeSystem}</option>
                        <option value="light">{t.themeLight}</option>
                        <option value="dark">{t.themeDark}</option>
                    </select>
                </div>
                {signedIn && <label className="dk-row"><span>{t.notify}</span><input type="checkbox" checked={info.notify} onChange={(e) => void set('app.setNotify', 'notify', e.target.checked)} /></label>}
                {signedIn && <label className="dk-row"><span>{t.alwaysTranslate}</span><input type="checkbox" checked={auto} onChange={(e) => setAutoTranslate(e.target.checked)} /></label>}
                {info.packaged && <label className="dk-row"><span>{t.startAtLogin}</span><input type="checkbox" checked={info.startAtLogin} onChange={(e) => void set('app.setStartAtLogin', 'startAtLogin', e.target.checked)} /></label>}
            </section>
            {me && (
                <section className="ac-card">
                    <div className="dk-row">
                        <span>{t.account}<br /><small className="dk-muted">{me.name}{me.email ? ` · ${me.email}` : ''}</small></span>
                        <button type="button" className="btn btn-danger" onClick={() => void signOutAsk()}>{t.signOut}</button>
                    </div>
                </section>
            )}
            <section className="ac-card">
                <h2><Ic name="download" />{t.updates}</h2>
                <div className="dk-row">
                    <span>{t.appVersion} {info.version}
                        <small data-update-state={update?.state || ''}>{updateText(update)}</small>
                    </span>
                    {update?.state === 'ready'
                        ? <button type="button" className="btn btn-primary" onClick={() => void call('app.installUpdate').catch(fail)}>{t.restart}</button>
                        : <button type="button" className="btn" aria-busy={busy || update?.state === 'checking'} disabled={busy || update?.state === 'checking' || update?.state === 'downloading'} onClick={() => void check()}>{t.checkUpdates}</button>}
                </div>
                {update?.state === 'downloading' && <progress aria-label={t.updates} value={update.percent} max={100} />}
                {!signedIn && <p className="dk-note">{t.updateNote}</p>}
            </section>
            {me && <TransferHistory key={me.id} />}
            {/* Advanced: folded; set once, or for when something goes wrong */}
            <details className="ac-card dk-advanced">
                <summary className="dk-h2">{t.advanced}</summary>
                <label className="dk-row">
                    <span>{t.transferLimit}</span>
                    <select value={info.transferLimit} onChange={e => {
                        void call<number>('transfer.limit', Number(e.target.value)).then(transferLimit =>
                            setInfo(i => i && { ...i, transferLimit })).catch(fail);
                    }}>
                        {[1, 2, 3, 4].map(n => <option key={n} value={n}>{n}</option>)}
                    </select>
                </label>
                {/* the PC's name stays signed out too: it is written into USB hand-ins, the offline tasker's way */}
                <div className="dk-row">
                    <label htmlFor="dk-pc">{t.pcName}<br /><small className="dk-muted">{t.pcNameHint}</small></label>
                    <span className="dk-inline">
                        <input id="dk-pc" type="text" maxLength={60} value={pc} onChange={(e) => setPc(e.target.value)} placeholder={t.pcNamePlaceholder} />
                        <button type="button" className="btn" onClick={() => void savePc()}>{t.save}</button>
                    </span>
                </div>
                {!info.builtIn && (
                    <div className="dk-row">
                        <label htmlFor="dk-site">{t.site}</label>
                        <span className="dk-inline">
                            <input id="dk-site" type="url" value={site} onChange={(e) => setSite(e.target.value)} spellCheck={false} />
                            <button type="button" className="btn" onClick={() => void saveSite()}>{t.save}</button>
                        </span>
                    </div>
                )}
                {signedIn && (
                    <>
                        <label className="dk-row"><span>{t.reportErrors}<br /><small className="dk-muted">{t.reportErrorsHint}</small></span><input type="checkbox" checked={info.reportErrors === true} onChange={(e) => void call<boolean>('app.setReportErrors', e.target.checked).then((v) => setInfo((i) => (i ? { ...i, reportErrors: v } : i)), fail)} /></label>
                        {update?.previous && (
                            <div className="dk-row">
                                <span>{t.goBackApp} ({update.previous})<br /><small className="dk-muted">{t.goBackAppHint}</small></span>
                                <button type="button" className="btn" onClick={() => void goBack()}>{t.goBackAppBtn}</button>
                            </div>
                        )}
                        <StudioUpdate />
                        <div className="dk-row">
                            <span>{t.studioGoBack}<br /><small className="dk-muted">{t.studioGoBackHint}</small></span>
                            <button type="button" className="btn" onClick={() => void studioBack()}>{t.goBackAppBtn}</button>
                        </div>
                        <div className="dk-row dk-row-text">
                            <span>{t.sharedTitle}<br /><small className="dk-muted">{t.sharedWhat}</small></span>
                        </div>
                        <div className="dk-row">
                            <span>{t.openWebsite}</span>
                            <button type="button" className="btn" onClick={() => openOutside('/start')}><Ic name="link" />{t.openWebsite}</button>
                        </div>
                    </>
                )}
            </details>
        </main>
    );
}
