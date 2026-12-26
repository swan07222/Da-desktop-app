// The Studio home: the shots on this PC and what to do with them (open in Studio, add from a USB stick or a shared folder, copy
// to a USB stick), practice, the guide and the self-test. The same page signed out (the offline tasker) and signed in (next to
// the workbench), where it also says what the team leader can see.
import { openOutside } from '../../app/router';
import { showError, studioMissing } from './StudioButtons';
import { FestivalBanner } from '../../shared/ui/FestivalBanner';
import { getLang, t as tr } from '../../shared/i18n/i18n';
import { account } from '../session/session';
import { Fragment, useEffect, useState } from 'react';
import { call, on, type NowShared, type StudioAdded, type StudioShot, type Transfer } from '../../shared/lib/bridge';
import { cx, Ic } from '../../shared/ui/bits';
import { confirm, Modal, toast } from '../../shared/ui/overlay';
import { Loading } from '../../shared/ui/ScreenState';
import { Menu } from '../../shared/ui/Menu';
import { loadStudio, useStudio } from './studio';
import { said, w } from '../../shared/i18n/words';
import { errorText } from '../../shared/lib/errorText';


async function run<T>(fn: () => Promise<T>, busy: (on: boolean) => void): Promise<T | null> {
    busy(true);
    try { return await fn(); } catch (e) { toast.error(errorText(e)); return null; } finally { busy(false); }
}

/** "Your team leader can see: shot SH010, Fix, score 4.5" */
export function SharedLine({ now }: { now: NowShared | null }) {
    if (!now) return null;
    const t = w();
    if (!now.signedIn) return <p className="dk-shared is-off">{t.sharedOff}</p>;
    if (now.shared.missing) return <p className="dk-shared is-off">{t.sharedMissing}</p>;
    const b = now.shared.body ?? now.shared.pending;
    // what was sent last can be a minute old: Studio may have opened since
    if (!b?.studioOpen) return <p className="dk-shared is-off">{now.shared.pending?.studioOpen ? t.sharedSoon : t.sharedNothing}</p>;
    const parts = [
        b.code ? `${t.shots} ${b.code}` : b.taskId ? b.taskId : t.sharedLocal,
        t.steps[b.step || 'choose'] || b.step,
        b.checking ? t.checkingNow : '',
        typeof b.score === 'number' ? `${t.score.toLowerCase()} ${b.score}` : ''
    ].filter(Boolean);
    return <p className="dk-shared" role="status"><Ic name="eye" />{t.shared}<b>{parts.join(', ')}</b></p>;
}


/** What to do with this shot next, in one plain sentence */
function nextStep(s: StudioShot, t: ReturnType<typeof w>, upload: boolean): string {
    if (s.status === 'broken') return '';
    if (s.status === 'new') return t.nextNew;
    if (s.status === 'working') return t.nextWorking;
    if (s.status === 'problems') return t.nextProblems;
    if (s.handedIn) return s.handedIn.pending ? t.handedInPending(s.handedIn.at, s.handedIn.to) : t.handedIn(s.handedIn.at, s.handedIn.to);
    return s.zip?.verifying ? t.zipVerifying : upload ? t.nextUpload : t.nextReady;
}

/** The reviewer's note, two lines at most until it is opened */
function Note({ text }: { text: string }) {
    const t = w();
    const [open, setOpen] = useState(false);
    const long = text.length > 220 || text.split('\n').length > 2;
    return (
        <div className="dk-note-box">
            <b>{t.reviewerNote}</b>
            <p className={cx('dk-note-text', !open && long && 'is-clamped')}>{text}</p>
            {long && <button type="button" className="dk-link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t.showLess : t.showMore}</button>}
        </div>
    );
}

function Status({ s }: { s: StudioShot }) {
    const t = w();
    return <span className={cx('dk-chip', `is-${s.status}`)}>{t.status[s.status] || s.status}</span>;
}

function UsbPicker({ pkg, onClose }: { pkg: string; onClose: () => void }) {
    const t = w();
    const [drives, setDrives] = useState<string[] | null>(null);
    const [busy, setBusy] = useState(false);
    // biome-ignore lint/correctness/useExhaustiveDependencies: looks the drives up when the list is empty (first time, and "try again")
    useEffect(() => { if (drives === null) void run(() => call<string[]>('studio.drives'), setBusy).then((d) => setDrives(d || [])); }, [drives]);
    const copy = async (drive: string) => {
        const out = await run(() => call<{ ok: boolean; done?: { package: string }[]; folder?: string; zh?: string; en?: string }>('studio.handIn', drive, pkg), setBusy);
        if (!out) return;
        if (!out.ok) { toast.error(said(out)); return; }
        const n = out.done?.length ?? 0;
        toast(n ? t.copied(n, out.folder || drive) : t.nothingToCopy);
        onClose();
    };
    return (
        <Modal title={t.pickDrive} onClose={onClose}>
            {busy && !drives && <Loading />}
            {drives && !drives.length && <p className="ac-lead">{t.noDrive}</p>}
            <div className="dk-actions">
                {(drives || []).map((d) => <button key={d} type="button" className="btn btn-primary" disabled={busy} onClick={() => void copy(d)}><Ic name="download" />{d}</button>)}
                <button type="button" className="btn" onClick={() => { setDrives(null); }} disabled={busy}>{t.retry}</button>
            </div>
        </Modal>
    );
}

export function StudioPage({ signedIn = false }: { signedIn?: boolean }) {
    const t = w();
    const { state, list, now, error } = useStudio();
    const [busy, setBusy] = useState(false);
    const [usb, setUsb] = useState<string | null>(null);
    const [lines, setLines] = useState<{ ok: boolean; lines: string[] } | null>(null);
    // problem: stand on the shot's first problem (the card Studio shows first for its last check)
    const open = (pkg = '', problem = false) => void run(async () => {
        const at = problem ? { problem: true } : undefined;
        const out = await call<{ askSwitch?: boolean; current?: string } | null>('studio.open', pkg, at);
        // Blender is open on another shot: ask before switching (never two Blenders)
        if (out?.askSwitch && await confirm(t.switchShot(out.current || '', pkg), { ok: t.switchOk })) await call('studio.open', pkg, { switch: true, ...at });
    }, setBusy);
    const add = async (kind: 'folder' | 'zip') => {
        const out = await run(() => call<StudioAdded>('studio.add', kind), setBusy);
        if (!out || out.cancelled) return;
        const words = [out.added.length ? t.added(out.added.length) : '', out.there.length ? t.already(out.there.length) : '', out.waiting ? t.zipsWaitForStudio : '',
            ...(out.errors || []).map((e) => said(e))].filter(Boolean);
        if (words.length) toast(words.join(' · '));
        void loadStudio();
    };
    const remove = async (pkg: string) => {
        if (!await confirm(t.removeShotAsk(pkg), { ok: t.removeShot, danger: true })) return;
        const out = await run(() => call<{ ok: boolean }>('studio.remove', pkg), setBusy);
        if (out?.ok) toast(t.removed(pkg));
        void loadStudio();
    };
    const removeItem = (pkg: string) => ({ label: t.removeShot, icon: 'trash', disabled: busy, onClick: () => void remove(pkg) });
    // shots whose upload runs now, from here or from Tasks: not offered again until it ends
    const [uploading, setUploading] = useState<Set<string>>(() => new Set());
    const mark = (taskId: string, going: boolean) => setUploading((was) => {
        if (going === was.has(taskId)) return was;
        const next = new Set(was);
        if (going) next.add(taskId); else next.delete(taskId);
        return next;
    });
    useEffect(() => on('transfer', (x: Transfer) => {
        if (x.kind === 'up' && x.taskId) mark(x.taskId, x.state === 'queued' || x.state === 'running' || x.state === 'retry');
    }), []);
    const upload = async (s: StudioShot) => {
        const taskId = s.site?.taskId;
        if (!taskId || uploading.has(taskId)) return;
        mark(taskId, true);
        try { await call('work.fromStudio', taskId, s.package); } catch (e) { mark(taskId, false); showError(e); }
    };
    const tool = async (channel: 'studio.selftest' | 'studio.update' | 'studio.goBack') => {
        const out = await run(() => call<{ ok: boolean; lines: string[]; cancelled?: boolean }>(channel), setBusy);
        if (out && !out.cancelled) setLines(out);
        void loadStudio();
    };
    // the same question as in Settings: one press here must not take Studio back a version
    const goBack = async () => {
        if (await confirm(t.studioGoBackHint, { ok: t.goBackAppBtn, danger: true })) await tool('studio.goBack');
    };
    const forceClose = async () => {
        if (!(await confirm(t.forceCloseAsk, { ok: t.forceClose, danger: true }))) return;
        await run(() => call('studio.forceClose'), setBusy);
        void loadStudio();
    };
    const ready = Boolean(state?.installed);
    const shots = list?.shots ?? [];
    const sendable = (s: StudioShot) => s.status === 'ready' && Boolean(s.zip) && !s.zip?.verifying && !s.handedIn;
    const atProblem = (s: StudioShot) => s.status === 'problems' && Boolean(s.top);
    // signed in, a passed shot of a task in this work group goes up to the site; the USB stick is for the others
    const canUpload = (s: StudioShot) => signedIn && sendable(s) && Boolean(s.site) && (!s.site?.org || s.site.org === account()?.orgId);
    const toSend = shots.filter((s) => sendable(s) && !canUpload(s));
    // the shot to carry on with: one being worked on or with problems first, then a new one
    const next = shots.find((s) => s.status === 'working' || s.status === 'problems') ?? shots.find((s) => s.status === 'new');
    const idle = !ready || busy;
    const missing = state && !ready && !state.installing;
    return (
        <main id="main" className="ac-main is-wide dk-studio">
            <FestivalBanner lang={getLang()} />
            <header className="dk-head">
                <img className="dk-studio-mark" src="/static/img/cube.svg" width={100} height={79} alt="" />
                <div>
                    <h1>{t.studio}</h1>
                    <p className="ac-lead">{missing ? studioMissing(state) : t.studioLead}</p>
                    {!signedIn && <p className="dk-note"><Ic name="lock" />{t.offlineNote}</p>}
                </div>
                <div className="dk-actions">
                    {missing ? (
                        <button type="button" className="btn btn-primary" onClick={() => openOutside('/app')}><Ic name="download" />{t.getStudio}</button>
                    ) : <button type="button" className="btn btn-primary" disabled={idle} onClick={() => open(next?.package ?? '', Boolean(next && atProblem(next)))}>
                        <Ic name="cube" />
                        <span className="dk-open-shot" title={state?.running ? undefined : next?.package}>
                            {state?.running ? t.studioOpen : next ? t.continueShot(next.package) : t.openStudio}
                        </span>
                    </button>}
                    <Menu label={t.tools} icon="sliders" align="right" items={[
                        { label: t.practice, icon: 'play', disabled: idle, onClick: () => open('practice') },
                        { label: t.guide, icon: 'help', disabled: !ready, onClick: () => void call('studio.guide').catch((e) => toast.error(errorText(e))) },
                        { label: t.selftest, icon: 'shield', disabled: !state?.python || busy, onClick: () => void tool('studio.selftest') },
                        { label: t.studioUpdate, icon: 'upload', disabled: !state?.python || busy || state?.running, onClick: () => void tool('studio.update') },
                        { label: t.goBack, icon: 'undo', disabled: !state?.python || busy || state?.running, onClick: () => void goBack() },
                        { label: t.openFolder, icon: 'folder', onClick: () => void call('studio.folder', '').catch((e) => toast.error(errorText(e))) }
                    ]} />
                </div>
            </header>
            {state?.installing && <Loading>{t.installing}</Loading>}
            {missing && state.error && <p className="dk-banner is-bad" role="alert">{said(state.error)}</p>}
            {state?.running && state.live?.stale && (
                <div className="dk-banner is-bad" role="alert">
                    <span>{t.studioStale}</span>
                    <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void forceClose()}>{t.forceClose}</button>
                </div>
            )}
            {state?.running && !state.live?.stale && state.live?.busy && (
                <p className="dk-banner" role="status">{t.studioBusy(state.live.busy, state.live.progress === null ? null : Math.round(state.live.progress * 100))}</p>
            )}
            {state?.running && state.live?.error && <p className="dk-banner is-bad" role="status">{said(state.live.error)}</p>}
            {error && <div className="dk-banner is-bad" role="alert">{error}<button type="button" className="btn btn-small" onClick={() => void loadStudio()}>{t.retry}</button></div>}
            {signedIn && <SharedLine now={now} />}
            <section className="ac-card">
                <div className="dk-card-head">
                    <h2>{t.shots} {list && <small>{shots.length}</small>}</h2>
                    <div className="dk-actions">
                        {toSend.length > 1 && (
                            <button type="button" className="btn btn-primary" disabled={idle} onClick={() => setUsb('')}><Ic name="download" />{t.copyAllUsb(toSend.length)}</button>
                        )}
                        {shots.length > 0 && <Menu label={t.addShots} icon="plus" align="right" items={[
                            { label: t.addFolders, icon: 'folder', disabled: busy, onClick: () => void add('folder') },
                            { label: t.addZips, icon: 'upload', disabled: busy, onClick: () => void add('zip') }
                        ]} />}
                    </div>
                </div>
                {list && list.zips.some((z) => !list.zipErrors?.[z]) && <p className="dk-note">{t.zipsWaiting(list.zips.filter((z) => !list.zipErrors?.[z]).length)}</p>}
                {list && list.zips.filter((z) => list.zipErrors?.[z]).map((z) => (
                    <p key={z} className="dk-note is-error">{t.zipBad(z, said(list.zipErrors?.[z]))}</p>
                ))}
                {!list && !error && <Loading />}
                {list && !shots.length && (
                    <div className="dk-first-shot">
                        <span className="dk-symbol"><Ic name="folder" /></span>
                        <strong>{t.emptyShots}</strong>
                        <p>{t.noShots}</p>
                        <div className="dk-actions">
                            <button type="button" className="btn" disabled={busy} onClick={() => void add('folder')}><Ic name="folder" />{t.addFolders}</button>
                            <button type="button" className="btn" disabled={busy} onClick={() => void add('zip')}><Ic name="upload" />{t.addZips}</button>
                        </div>
                    </div>
                )}
                {shots.length > 0 && (
                    <table className="dk-shots">
                        <tbody>
                            {shots.map((s) => (
                                <Fragment key={s.package}>
                                    <tr className={cx(s.status === 'broken' && 'is-broken', s.notes && 'has-note')}>
                                        <td className="dk-pkg">
                                            <b>{s.package}</b>{s.fix && <span className="dk-chip is-fix">{t.fixTag}</span>}
                                            <small>{s.site ? t.fromSite(s.site.code || s.site.taskId) : t.local}</small>
                                            {s.problem && <small className="dk-bad">{said(s.problem)}</small>}
                                        </td>
                                        <td className="dk-state">
                                            <Status s={s} />
                                            <small>{nextStep(s, t, canUpload(s))}</small>
                                            {atProblem(s) && s.top?.title && <small className="dk-main-problem">{t.mainProblem(said(s.top.title), s.top.count - 1)}</small>}
                                        </td>
                                        <td className="dk-score">{s.check && typeof s.check.score === 'number' ? `${t.score} ${s.check.score} / 5` : ''}</td>
                                        <td className="dk-row-actions"><div className="dk-act">
                                            {canUpload(s) ? (
                                                <>
                                                    <button type="button" className="btn btn-primary" disabled={uploading.has(s.site!.taskId)} aria-busy={uploading.has(s.site!.taskId) || undefined}
                                                        onClick={() => void upload(s)}><Ic name="upload" />{uploading.has(s.site!.taskId) ? t.uploading : tr('desk.tasks.uploadPassedZip')}</button>
                                                    <Menu label="…" title={t.more} align="right" items={[{ label: t.openShot, icon: 'cube', disabled: idle, onClick: () => open(s.package) },
                                                        { label: t.copyUsb, icon: 'download', disabled: busy, onClick: () => setUsb(s.package) }, removeItem(s.package)]} />
                                                </>
                                            ) : sendable(s) ? (
                                                <>
                                                    <button type="button" className="btn btn-primary" disabled={busy} onClick={() => setUsb(s.package)}><Ic name="download" />{t.copyUsb}</button>
                                                    <Menu label="…" title={t.more} align="right" items={[{ label: t.openShot, icon: 'cube', disabled: idle, onClick: () => open(s.package) }, removeItem(s.package)]} />
                                                </>
                                            ) : atProblem(s) ? (
                                                <>
                                                    <button type="button" className="btn" disabled={idle} onClick={() => open(s.package, true)}><Ic name="cube" />{t.openAtProblem}</button>
                                                    <Menu label="…" title={t.more} align="right" items={[{ label: t.openShot, icon: 'cube', disabled: idle, onClick: () => open(s.package) }, removeItem(s.package)]} />
                                                </>
                                            ) : (
                                                <>
                                                    <button type="button" className="btn" disabled={idle || s.status === 'broken'} onClick={() => open(s.package)}>{t.openShot}</button>
                                                    <Menu label="…" title={t.more} align="right" items={[removeItem(s.package)]} />
                                                </>
                                            )}
                                        </div></td>
                                    </tr>
                                    {s.notes && <tr className="dk-note-row"><td colSpan={4}><Note text={s.notes} /></td></tr>}
                                </Fragment>
                            ))}
                        </tbody>
                    </table>
                )}
            </section>
            {state?.version && <p className="dk-note dk-version">{t.version(state.version)}</p>}
            {usb !== null && <UsbPicker pkg={usb} onClose={() => { setUsb(null); void loadStudio(); }} />}
            {lines && (
                <Modal title={lines.ok ? t.selftestOk : t.selftestBad} onClose={() => setLines(null)} wide>
                    <pre className="dk-lines">{lines.lines.join('\n')}</pre>
                </Modal>
            )}
        </main>
    );
}
