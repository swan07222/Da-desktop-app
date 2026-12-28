// Ybtianke Studio for one task, from any list (Tasks, Team now):
//   - NextStep: the tasker's own task, or a free one: one main button that follows the work: Take (it downloads into Studio) →
//     Download to Studio → Open in Studio → Upload (the passed ZIP from Studio) → Waiting for review → Done. Returned shots
//     start at Fix. Its progress is the task's, whichever screen started it (shared/lib/moving.ts).
//   - StudioButton "Fix" / "Review" (useStudioCopy): someone else's upload (team leader, reviewer, admin) through studio.review
//     { org, taskId, url, mode }: 'fix' editable, 'review' read-only (backend/studio/review.js).
// Opening asks first when Blender is open on another shot (never two Blenders), and says "Opening Blender…" until Studio runs.
// A failure says the main process's own words ({ zh, en }); a sign-in gate (password, two-step) offers the website.
import { useEffect, useMemo, useRef, useState } from 'react';
import { call, on, type Transfer } from '../../shared/lib/bridge';
import { go, openOutside } from '../../app/router';
import { cx, Ic } from '../../shared/ui/bits';
import { confirm, toast } from '../../shared/ui/overlay';
import { account } from '../session/session';
import { loadStudio, shotOfTask, useStudio } from './studio';
import { canSend, sendFromStudio } from './handIn';
import { said, w } from '../../shared/i18n/words';
import { t as tr } from '../../shared/i18n/i18n';
import { errorText, refused, whyFailed } from '../../shared/lib/errorText';
import { fmtBytes } from '../../shared/lib/format';
import { useMoving } from '../../shared/lib/moving';
import { dockItems } from '../../shared/ui/Transfers';

const ID = /^[A-Za-z0-9_.:-]{1,120}$/;
/** No Studio on this PC that can be used: why, else ''. Every button that opens Studio is then switched off */
export function studioMissing(state: { installed: boolean; installing: boolean; blender: boolean } | null | undefined) {
    if (!state || state.installed || state.installing) return '';
    return state.blender ? w().missing : w().noBlender;
}

/** The work group to ask under: the one given when it is an id, else the signed-in account's */
const orgOr = (org: string) => (ID.test(org) ? org : account()?.orgId || '');

type Err = { zh?: string; en?: string; message?: string; code?: string; page?: string; guide?: string };
/** The words of a failure; the password and two-step gates of the site come with the page to open */
/** A task that waits until the person has read the project's guide: why, with the way there */
export const sayGuide = (why: string, production: string) =>
    toast.error(why, <button type="button" className="dk-link" onClick={() => void go(`/documents?production=${encodeURIComponent(production)}`)}>{tr('desk.tasks.openGuide')}</button>);

export function showError(e: unknown) {
    const x = (e || {}) as Err;
    const text = errorText(x);
    if (x.page && (x.code === 'password-needed' || x.code === 'two-factor-needed')) {
        toast.error(`${text} ${w().openWebsite}…`);
        openOutside(x.page);
        return;
    }
    if (x.guide) sayGuide(text, x.guide); else toast.error(text);
}

/** "Opening Blender…" until the main process says Blender's window is there (studio-opening: ready, slow or failed) */
function waitForStudio(pkg: string, set: (s: string) => void) {
    set(w().openingStudio);
    return new Promise<void>((done) => {
        let off = () => {};
        const end = () => { off(); clearTimeout(timer); set(''); done(); };
        const timer = setTimeout(end, 200_000);
        off = on('studio-opening', (x: { package?: string; state?: string; zh?: string; en?: string }) => {
            if (pkg && x.package && x.package !== pkg && !x.package.endsWith(`/${pkg}`)) return;
            if (x.state === 'starting') return;
            if (x.state === 'slow') toast(w().studioSlow);
            if (x.state === 'failed') toast.error(said(x) || w().studioFailed);
            end();
        });
    });
}

type Switch = { askSwitch?: boolean; current?: string };
/** Blender is open on another shot (the main process says so: askSwitch): ask before switching; never two Blenders */
async function askSwitch(out: Switch | null | undefined, pkg: string) {
    if (!out?.askSwitch) return false;
    return confirm(w().switchShot(out.current || '', pkg), { ok: w().switchOk });
}

/** Open a shot that is already in Studio, with the question and the waiting above */
async function openInStudio(pkg: string, set: (s: string) => void) {
    let out = await call<Switch>('studio.open', pkg);
    if (out?.askSwitch) {
        if (!(await askSwitch(out, pkg))) return;
        out = await call<Switch>('studio.open', pkg, { switch: true });
    }
    await waitForStudio(pkg, set);
}

/** The Blender file a shot is begun from (a website task brings its video only), picked on this PC; then the shot opens in Studio */
export async function addBlendTo(pkg: string, set: (s: string) => void) {
    if (!(await call<{ package: string } | null>('studio.addBlend', pkg))) return;
    await loadStudio();
    await openInStudio(pkg, set);
}

type Out = { ok: boolean; package: string; kept?: boolean; zh?: string; en?: string };

// Transfers that ended, by id: one can end before its starter learns its id (a shot already in Studio is linked and opened
// at once), and the button would wait for an event that went by
const finished = new Map<string, Transfer>();
let keeping = false;
function keepFinished() {
    if (keeping) return;
    keeping = true;
    on('transfer', (x: Transfer) => {
        if (x.state !== 'done' && x.state !== 'failed' && x.state !== 'stopped') return;
        finished.set(x.id, x);
        if (finished.size > 50) finished.delete(finished.keys().next().value as string);
    });
}

/** A failed transfer that has its row in Transfers */
const dockSays = (x: Transfer) => dockItems().some((i) => i.state === 'failed' && i.name === x.name);

/** How far a transfer is, in the words of a button */
export function progressOf(x: Pick<Transfer, 'kind' | 'state' | 'pct' | 'paused' | 'text'>) {
    const t = w();
    if (x.paused) return t.pausedFile;
    if (x.state === 'queued') return t.queued;
    // the shot is here and waits for its place: Studio has the old copy open
    if (x.kind === 'down' && x.state === 'running' && x.text && x.pct >= 100) return t.closeToFinish;
    return `${x.kind === 'up' ? t.uploading : t.fetchingToStudio} ${x.pct || 0}%`;
}

/** One transfer of the main process (download into Studio, upload from Studio): its progress on the button */
function useTransfer(set: (s: string) => void) {
    keepFinished();
    const handle = useRef<(x: Transfer) => void>(() => {});
    // mine.current = id: this button follows that transfer (one that ended already is answered at once)
    const mine = useMemo(() => {
        let id = '';
        return {
            get current() { return id; },
            set current(v: string) {
                id = v;
                const done = v ? finished.get(v) : undefined;
                if (done) queueMicrotask(() => handle.current(done));
            }
        };
    }, []);
    useEffect(() => on('transfer', (x: Transfer) => handle.current(x)), []);
    handle.current = (x: Transfer) => {
        if (!mine.current || x.id !== mine.current) return;
        if (x.state === 'queued' || x.state === 'running' || x.state === 'retry') { set(progressOf(x)); return; }
        mine.current = '';
        set('');
        const y = x as Transfer & Switch & { package?: string; hint?: { zh?: string; en?: string } };
        if (y.askSwitch && y.package) {
            void askSwitch(y, y.package).then((yes) => { if (yes) void call('studio.open', y.package, { switch: true }).then(() => waitForStudio(y.package || '', set)).catch(showError); });
            return;
        }
        if (x.state === 'done' && (y as { opened?: boolean }).opened && y.package) { void waitForStudio(y.package, set); void loadStudio(); return; }
        // (Transfers says why, and opens for it: not a second time here)
        if (x.state === 'failed' && !x.result && !dockSays(x)) toast.error(whyFailed(x) || w().loadFailed);
        else if (x.result) { if (x.result.good || x.result.waiting) toast(x.result.waiting ? w().uploadChecking : w().uploadPassed); else toast.error(x.result.text || w().uploadRefused); }
        else if (x.state === 'done' && x.text) toast(x.text);
        void loadStudio();
    };
    return mine;
}

/**
 * Someone else's upload into Studio: 'fix' as a working shot, 'review' as a read-only copy. busy: what it is doing ('' when nothing);
 * missing: why it cannot (no Studio here)
 */
export function useStudioCopy({ org, taskId, code = '', url, mode = 'fix' }: { org: string; taskId: string; code?: string; url?: string; mode?: 'fix' | 'review' }) {
    const { state } = useStudio();
    const [busy, setBusy] = useState('');
    const go = async () => {
        if (busy) return;
        try {
            setBusy(w().fetchingToStudio);
            const out = await call<Out & Switch>('studio.review', { org: orgOr(org), taskId, ...(url ? { url } : {}), mode, code });
            if (out?.askSwitch) {
                setBusy('');
                if (await askSwitch(out, out.package || code)) await openInStudio(out.package, setBusy);
                return;
            }
            toast(out?.kept ? said(out) : w().reviewOpened(out?.package || code || taskId));
            await waitForStudio(out?.package || '', setBusy);
        } catch (e) {
            setBusy('');
            showError(e);
        }
    };
    return { busy, missing: studioMissing(state), go };
}

export function StudioButton({ org, taskId, code = '', url, mode = 'fix', primary = false, className }: {
    org: string; taskId: string; code?: string; url?: string; mode?: 'fix' | 'review'; primary?: boolean; className?: string;
}) {
    const t = w();
    const { busy, missing, go } = useStudioCopy({ org, taskId, code, url, mode });
    return (
        <button type="button" className={cx('btn dk-studio-btn', primary && 'btn-primary', className)} disabled={Boolean(busy || missing)} aria-busy={Boolean(busy) || undefined}
            title={missing || (mode === 'fix' ? t.fixInStudio : t.reviewInStudio)} onClick={() => void go()}>
            <Ic name={mode === 'fix' ? 'pencil' : 'eye'} />{busy || (mode === 'fix' ? t.fix : t.review)}
        </button>
    );
}

type Task = { id: string; code: string; pkg: string; state: string; claim?: string; sub: { name: string; sha?: string; size?: number } | null; size?: number };
const zipOf = (r: Task) => `${(r.pkg || r.id).replace(/\.zip$/i, '')}.zip`;

/**
 * What the one button of a task does next (NextStep draws it; the row's ⋯ menu uses the same steps):
 *   take     a free task: it is taken by the download into Studio, so the pay time starts when the download ends
 *   get      my task, not here yet, or returned: the main process brings what is needed (the reviewer's words, another PC's upload)
 *   blend    it is here with its video only: the Blender file it is begun from is picked
 *   open     the shot is here and not finished
 *   upload   its ZIP passed the check and the site does not have it
 * onRefused: the site said no, so the task is not what its row says; it is read again
 */
export function useNextStep(r: Task, onRefused: () => void = () => {}) {
    const { list, state } = useStudio();
    const [busy, setBusy] = useState('');
    const moving = useMoving(r.id);
    const mine = useTransfer(setBusy);
    const shot = shotOfTask(list, r.id);
    const free = r.claim === 'none';
    const lacks = shot?.lacks;
    const step: 'take' | 'get' | 'blend' | 'open' | 'upload' = canSend(shot, r) ? 'upload' : free ? 'take'
        : r.state === 'fix' || !shot || lacks === 'video' ? 'get' : lacks === 'blend' ? 'blend' : 'open';
    // the same task started from another screen: its progress is shown here too
    const on = moving?.up || moving?.down;
    const now = on ? progressOf(on) : '';

    const run = async (what: () => Promise<string | void>, words: string) => {
        if (busy) return;
        setBusy(words);
        try {
            const id = await what();
            if (id) mine.current = id; else if (id !== undefined) setBusy('');
        } catch (e) {
            mine.current = '';
            setBusy('');
            showError(e);
            if (refused(e)) onRefused();
        }
    };
    const toStudio = () => run(async () => (await call<{ id?: string } | null>('work.toStudio', r.id, zipOf(r), r.code, free ? { take: true } : undefined))?.id || '', shot ? w().openingStudio : w().fetchingToStudio);
    const upload = () => run(() => (shot ? sendFromStudio(r.id, shot.package) : Promise.resolve('')), w().uploading);
    const open = () => run(async () => { if (shot) await openInStudio(shot.package, setBusy); setBusy(''); }, w().openingStudio);
    const blend = () => run(async () => { if (shot) await addBlendTo(shot.package, setBusy); setBusy(''); }, w().addingBlend);
    return {
        shot, step, busy: busy || now, missing: studioMissing(state), toStudio, upload, open,
        go: () => (step === 'upload' ? upload() : step === 'blend' ? blend() : step === 'open' ? open() : toStudio())
    };
}
export type Next = ReturnType<typeof useNextStep>;

/** The tasker's own task, or a free one: the one button that takes it to its next step (next: useNextStep of the same task) */
export function NextStep({ r, next }: { r: Task; next: Next }) {
    const t = w();
    if (r.state === 'approved' || r.state === 'final') return null; // (its state is beside its name)
    if (next.missing && r.state !== 'review') {
        return <button type="button" className="btn dk-next" disabled title={next.missing}><Ic name="pencil" />{t.fixInStudio}</button>;
    }
    // uploaded: nothing to press while it waits. A newer ZIP that passed the check is offered: it replaces the one waiting
    if (r.state === 'review' && next.step !== 'upload' && !next.busy) return <span className="dk-step is-wait"><Ic name="clock" />{t.waitingReview}</span>;
    const [icon, text, title] = {
        take: ['plus', t.take, t.takeToStudioTitle],
        get: r.state === 'fix' ? ['pencil', t.fix, t.fixInStudio] : ['download', t.toStudio, ''],
        blend: ['plus', t.addBlend, t.needsBlend],
        open: r.state === 'fix' ? ['pencil', t.fix, t.fixInStudio] : ['cube', t.openShot, ''],
        upload: ['upload', tr('desk.tasks.uploadPassedZip'), r.state === 'review' ? t.uploadNewer : '']
    }[next.step];
    // what it downloads: the shot, or the upload that came back
    const bytes = next.shot || next.step === 'upload' ? 0 : r.state === 'fix' ? r.sub?.size : r.size;
    return (
        <button type="button" className="btn btn-primary dk-next" disabled={Boolean(next.busy)} aria-busy={Boolean(next.busy) || undefined} title={title || undefined} onClick={() => void next.go()}>
            <Ic name={icon} />{next.busy || `${text}${bytes ? ` · ${fmtBytes(bytes, { digits: 0 })}` : ''}`}
        </button>
    );
}

/** "On this PC": the task's shot is in Studio here, with the score of its last check */
export function OnThisPc({ taskId }: { taskId: string }) {
    const { list } = useStudio();
    const shot = shotOfTask(list, taskId);
    if (!shot) return null;
    const t = w();
    const score = shot.check && typeof shot.check.score === 'number' ? ` · ${shot.check.score}` : '';
    return <span className={cx('dk-chip dk-onpc', shot.zip && 'is-ok')} title={shot.package}><Ic name="cube" />{t.onThisPc}{score}</span>;
}
