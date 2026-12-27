// The Studio home: the shots on this PC and what to do with them (open in Studio, add from a USB stick or a shared folder, copy
// to a USB stick), practice, the guide and the self-test. The same page signed out (the offline tasker) and signed in (next to
// the workbench), where it also says what the team leader can see.
import { openOutside } from '../../app/router';
import { canSend, sendFromStudio } from './handIn';
import { broughtBack, returnedOf, returnWords, useReturned } from './returned';
import { addBlendTo, NextStep, progressOf, showError, studioMissing, useNextStep } from './StudioButtons';
import { FestivalBanner } from '../../shared/ui/FestivalBanner';
import { getLang, t as tr } from '../../shared/i18n/i18n';
import { account } from '../session/session';
import { Fragment, useEffect, useState } from 'react';
import { call, type NowShared, type StudioAdded, type StudioShot, type Transfer } from '../../shared/lib/bridge';
import { useAllMoving } from '../../shared/lib/moving';
import { cx, Ic } from '../../shared/ui/bits';
import { confirm, Modal, toast } from '../../shared/ui/overlay';
import { Loading } from '../../shared/ui/ScreenState';
import { Menu } from '../../shared/ui/Menu';
import { loadStudio, useStudio } from './studio';
import type { RowData } from '../tasks/rowTypes';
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


/** What to do with this shot next, in one plain sentence. upload: it can go up now; signedIn: somebody is signed in; back: it was returned */
function nextStep(s: StudioShot, t: ReturnType<typeof w>, upload: boolean, signedIn: boolean, back: RowData | null): string {
    if (back && !broughtBack(s, back)) return t.nextReturned;
    if (s.status === 'broken') return s.lacks === 'blend' ? t.needsBlend : '';
    if (s.status === 'new') return back || s.fix ? t.nextFixing : t.nextNew;
    if (s.status === 'working') return s.fix ? t.nextFixing : t.nextWorking;
    if (s.status === 'problems') return t.nextProblems;
    // (what was handed in is the upload that came back: nothing is changed in it yet)
    if (back && s.handedIn) return t.nextFixing;
    if (s.handedIn) {
        const to = s.handedIn.to === 'website' ? t.website : s.handedIn.to;
        return s.handedIn.pending ? t.handedInPending(s.handedIn.at, to) : t.handedIn(s.handedIn.at, to);
    }
    if (s.zip?.verifying) return t.zipVerifying;
    if (s.refused) return t.nextRefused;
    if (!s.site) return t.nextReady;
    if (s.site.desk === 'reviewer') return t.nextNoDesk;
    return upload ? (s.site.desk === 'team' ? t.nextTeam : t.nextUpload) : signedIn ? t.nextOtherGroup : t.nextSignIn;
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
    // only its video is here yet: still to do, nothing is wrong with it
    const status = s.lacks === 'blend' ? 'new' : s.status;
    return <span className={cx('dk-chip', `is-${status}`)}>{t.status[status] || status}</span>;
}

/** Which stick to copy these shots' ZIPs to */
function UsbPicker({ pkgs, onClose }: { pkgs: string[]; onClose: () => void }) {
    const t = w();
    const [drives, setDrives] = useState<{ root: string; name: string }[] | null>(null);
    const [busy, setBusy] = useState(false);
    // biome-ignore lint/correctness/useExhaustiveDependencies: looks the drives up when the list is empty (first time, and "try again")
    useEffect(() => { if (drives === null) void run(() => call<{ root: string; name: string }[]>('studio.drives'), setBusy).then((d) => setDrives(d || [])); }, [drives]);
    const copy = async (drive: string) => {
        const out = await run(() => call<{ ok: boolean; done?: { package: string }[]; left?: string[]; folder?: string; zh?: string; en?: string }>('studio.handIn', drive, pkgs), setBusy);
        if (!out) return;
        if (!out.ok) { toast.error(said(out)); return; }
        const n = out.done?.length ?? 0;
        if (n) toast(t.copied(n, out.folder || drive));
        // one that changed meanwhile, or whose ZIP is gone: named, never only "nothing to copy"
        if (out.left?.length) toast.error(t.usbLeft(out.left.join(', ')));
        else if (!n) toast(t.nothingToCopy);
        onClose();
    };
    return (
        <Modal title={t.pickDrive} onClose={onClose}>
            <p className="ac-lead">{t.usbShots(pkgs.length, `${pkgs.slice(0, 8).join(', ')}${pkgs.length > 8 ? ' …' : ''}`)}</p>
            {busy && !drives && <Loading />}
            {drives && !drives.length && <p className="ac-lead">{t.noDrive}</p>}
            <div className="dk-actions">
                {(drives || []).map((d) => <button key={d.root} type="button" className="btn btn-primary" disabled={busy} onClick={() => void copy(d.root)}><Ic name="download" />{d.name || d.root}</button>)}
                <button type="button" className="btn" onClick={() => { setDrives(null); }} disabled={busy}>{t.retry}</button>
            </div>
        </Modal>
    );
}

export function StudioPage({ signedIn = false }: { signedIn?: boolean }) {
    const t = w();
    const { state, list, now, error } = useStudio();
    const [busy, setBusy] = useState(false);
    const [usb, setUsb] = useState<string[] | null>(null);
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
        const good = [out.added.length ? t.added(out.added.length) : '', out.there.length ? t.already(out.there.length) : '', out.waiting ? t.zipsWaitForStudio : ''].filter(Boolean);
        const bad = [...(out.errors || []).map((e) => said(e)), out.skipped?.length ? t.notShots(out.skipped.slice(0, 5).join(', ')) : ''].filter(Boolean);
        if (good.length) toast(good.join(' · '));
        if (bad.length) toast.error(bad.join(' '));
        void loadStudio();
    };
    const remove = async (s: StudioShot) => {
        const unsent = !s.handedIn && s.status !== 'new' && s.status !== 'broken';
        if (!await confirm(`${unsent ? `${t.removeUnsent} ` : ''}${t.removeShotAsk(s.package)}`, { ok: t.removeShot, danger: true })) return;
        const out = await run(() => call<{ ok: boolean }>('studio.remove', s.package), setBusy);
        if (out?.ok) toast(t.removed(s.package));
        void loadStudio();
    };
    const removeZip = async (zip: string) => {
        if ((await run(() => call<{ ok: boolean }>('studio.remove', zip), setBusy))?.ok) toast(t.removed(zip));
        void loadStudio();
    };
    // what moves now, started here or from Tasks: shown on the shot, and not offered again until it ends
    const moving = useAllMoving();
    const upload = async (s: StudioShot) => {
        try { await sendFromStudio(s.site!.taskId, s.package); } catch (e) { showError(e); }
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
    // a passed shot of a website task goes up to the site, from its own work group; the USB stick is for the shots of no task (a task's
    // ZIP can still be put on one, from its ⋯)
    const canUpload = (s: StudioShot) => signedIn && s.status === 'ready' && Boolean(s.site) && canSend(s) && (!s.site?.org || s.site.org === account()?.orgId);
    const toSend = shots.filter((s) => sendable(s) && !s.site);
    const returned = useReturned(signedIn && shots.some((s) => s.site && !s.site.desk));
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
            {signedIn && ready && <SharedLine now={now} />}
            <section className="ac-card">
                <div className="dk-card-head">
                    <h2>{t.shots} {list && <small>{shots.length}</small>}</h2>
                    <div className="dk-actions">
                        {toSend.length > 1 && (
                            <button type="button" className="btn btn-primary" disabled={idle} onClick={() => setUsb(toSend.map((s) => s.package))}><Ic name="download" />{t.copyAllUsb(toSend.length)}</button>
                        )}
                        {shots.length > 0 && <Menu label={t.addShots} icon="plus" align="right" items={[
                            { label: t.addFolders, icon: 'folder', disabled: busy, onClick: () => void add('folder') },
                            { label: t.addZips, icon: 'upload', disabled: busy, onClick: () => void add('zip') }
                        ]} />}
                    </div>
                </div>
                {list && list.zips.some((z) => !list.zipErrors?.[z]) && <p className="dk-note">{t.zipsWaiting(list.zips.filter((z) => !list.zipErrors?.[z]).length)}</p>}
                {list && list.zips.filter((z) => list.zipErrors?.[z]).map((z) => (
                    <p key={z} className="dk-note is-error">{t.zipBad(z, said(list.zipErrors?.[z]))}
                        <button type="button" className="dk-link" disabled={busy || state?.running} title={state?.running ? t.errStudioOpen : undefined} onClick={() => void removeZip(z)}>{t.removeShot}</button></p>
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
                            {shots.map((s) => {
                                const back = returnedOf(returned, s);
                                // a repair that was handed in waits for its review: its words are done with
                                const done = s.fix && Boolean(s.handedIn) && !back;
                                const note = back && !broughtBack(s, back) ? returnWords(back) : done ? '' : s.notes;
                                return (
                                <Fragment key={s.package}>
                                    <tr className={cx(s.status === 'broken' && s.lacks !== 'blend' && 'is-broken', note && 'has-note')}>
                                        <td className="dk-pkg">
                                            <b>{s.package}</b>{(back || (s.fix && !done)) && <span className="dk-chip is-fix">{t.fixTag}</span>}
                                            <small>{s.site ? t.fromSite(s.site.code || s.site.taskId) : t.local}</small>
                                            {s.problem && s.lacks !== 'blend' && <small className="dk-bad">{said(s.problem)}</small>}
                                        </td>
                                        <td className="dk-state">
                                            <Status s={s} />
                                            <small>{nextStep(s, t, canUpload(s), signedIn, back)}</small>
                                            {s.copied && !s.handedIn && <small>{t.onStick(s.copied.at, s.copied.to)}</small>}
                                            {atProblem(s) && s.top?.title && <small className="dk-main-problem">{t.mainProblem(said(s.top.title), s.top.count - 1)}</small>}
                                        </td>
                                        <td className="dk-score">{s.check && typeof s.check.score === 'number' ? `${t.score} ${s.check.score} / 5` : ''}</td>
                                        <td className="dk-row-actions"><div className="dk-act">
                                            <ShotActions s={s} back={back} up={s.site ? moving[s.site.taskId]?.up : undefined} upload={canUpload(s) ? () => void upload(s) : null}
                                                stick={sendable(s) && !busy ? () => setUsb([s.package]) : null} problem={atProblem(s)} idle={idle} busy={busy} running={Boolean(state?.running)} open={open} remove={() => void remove(s)} />
                                        </div></td>
                                    </tr>
                                    {note && <tr className="dk-note-row"><td colSpan={4}><Note text={note} /></td></tr>}
                                </Fragment>
                                );
                            })}
                        </tbody>
                    </table>
                )}
            </section>
            {state?.version && <p className="dk-note dk-version">{t.version(state.version)}</p>}
            {usb !== null && <UsbPicker pkgs={usb} onClose={() => { setUsb(null); void loadStudio(); }} />}
            {lines && (
                <Modal title={lines.ok ? t.selftestOk : t.selftestBad} onClose={() => setLines(null)} wide>
                    <pre className="dk-lines">{lines.lines.join('\n')}</pre>
                </Modal>
            )}
        </main>
    );
}

/** The main button of a returned shot, the one it has in Tasks: Fix brings the reviewer's words into Studio with it */
function FixStep({ r }: { r: RowData }) {
    const next = useNextStep(r);
    return <NextStep r={r} next={next} />;
}

/** A shot's one main button (hand it in, else open it) and its ⋯ (back: the site returned it; up: its upload on the way; upload, stick: null when that cannot be done) */
function ShotActions({ s, back, up, upload, stick, problem, idle, busy, running, open, remove }: {
    s: StudioShot; back: RowData | null; up?: Transfer; upload: (() => void) | null; stick: (() => void) | null; problem: boolean; idle: boolean; busy: boolean; running: boolean;
    open: (pkg: string, problem?: boolean) => void; remove: () => void;
}) {
    const t = w();
    const usbFirst = Boolean(stick) && !s.site;
    const handIn = Boolean(up || upload || usbFirst);
    return (
        <>
            {back ? <FixStep r={back} />
                : up ? <button type="button" className="btn btn-primary" disabled aria-busy><Ic name="upload" />{progressOf(up)}</button>
                : upload ? <button type="button" className="btn btn-primary" onClick={upload}><Ic name="upload" />{tr('desk.tasks.uploadPassedZip')}</button>
                    : usbFirst ? <button type="button" className="btn btn-primary" onClick={stick!}><Ic name="download" />{t.copyUsb}</button>
                        : s.lacks === 'blend' ? <button type="button" className="btn" disabled={busy} onClick={() => void addBlendTo(s.package, () => {}).catch(showError)}><Ic name="plus" />{t.addBlend}</button>
                        : problem ? <button type="button" className="btn" disabled={idle} onClick={() => open(s.package, true)}><Ic name="cube" />{t.openAtProblem}</button>
                            : <button type="button" className="btn" disabled={idle || s.status === 'broken'} onClick={() => open(s.package)}><Ic name="cube" />{t.openShot}</button>}
            <Menu label="⋯" title={t.more} align="right" items={[
                (handIn || problem) && (!back || broughtBack(s, back)) && { label: t.openShot, icon: 'cube', disabled: idle, onClick: () => open(s.package) },
                stick && !usbFirst && { label: t.copyUsb, icon: 'download', onClick: stick },
                { label: t.removeShot, icon: 'trash', danger: true, disabled: busy || running || Boolean(up), title: running ? t.errStudioOpen : undefined, onClick: remove }
            ]} />
        </>
    );
}
