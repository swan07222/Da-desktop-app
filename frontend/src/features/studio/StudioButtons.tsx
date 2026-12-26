// Ybtianke Studio for one task, from any list (Tasks, Team now):
//   - NextStep: the tasker's own task, one main button that follows the work: Download to Studio → Fix (open in Studio) →
//     Upload (the passed ZIP from Studio) → Waiting for review → Done. Returned shots start at Fix.
//   - StudioButton "Fix" / "Review": the own task goes into Studio through work.toStudio (it opens Studio when done; a shot of
//     this task already in Studio is opened as it is); anyone else's (team leader, reviewer, admin) through studio.review
//     { org, taskId, url, mode }: 'fix' editable, 'review' read-only (backend/studio/review.js).
// Opening asks first when Blender is open on another shot (never two Blenders), and says "Opening Blender…" until Studio runs.
// A failure says the main process's own words ({ zh, en }); a sign-in gate (password, two-step) offers the website.
import { useEffect, useMemo, useRef, useState } from 'react';
import { call, on, type Transfer } from '../../shared/lib/bridge';
import { openOutside } from '../../app/router';
import { cx, Ic } from '../../shared/ui/bits';
import { confirm, toast } from '../../shared/ui/overlay';
import { account } from '../session/session';
import { loadStudio, shotOfTask, useStudio } from './studio';
import { said, w } from '../../shared/i18n/words';
import { t as tr } from '../../shared/i18n/i18n';
import { errorText } from '../../shared/lib/errorText';

const ID = /^[A-Za-z0-9_.:-]{1,120}$/;
/** No Studio on this PC that can be used: why, else ''. Every button that opens Studio is then switched off */
export function studioMissing(state: { installed: boolean; installing: boolean; blender: boolean } | null | undefined) {
    if (!state || state.installed || state.installing) return '';
    return state.blender ? w().missing : w().noBlender;
}

/** The work group to ask under: the one given when it is an id, else the signed-in account's */
const orgOr = (org: string) => (ID.test(org) ? org : account()?.orgId || '');

type Err = { zh?: string; en?: string; message?: string; code?: string; page?: string };
/** The words of a failure; the password and two-step gates of the site come with the page to open */
export function showError(e: unknown) {
    const x = (e || {}) as Err;
    const text = errorText(x);
    if (x.page && (x.code === 'password-needed' || x.code === 'two-factor-needed')) {
        toast.error(`${text} ${w().openWebsite}…`);
        openOutside(x.page);
        return;
    }
    toast.error(text);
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

/** One transfer of the main process (download into Studio, upload from Studio): its progress on the button */
function useTransfer(set: (s: string) => void, prefix: () => string) {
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
        if (x.state === 'queued') { set(w().queued); return; }
        if (x.state === 'running' || x.state === 'retry') { set(`${prefix()} ${x.pct || 0}%`); return; }
        mine.current = '';
        set('');
        const y = x as Transfer & Switch & { package?: string; hint?: { zh?: string; en?: string } };
        if (y.askSwitch && y.package) {
            void askSwitch(y, y.package).then((yes) => { if (yes) void call('studio.open', y.package, { switch: true }).then(() => waitForStudio(y.package || '', set)).catch(showError); });
            return;
        }
        if (x.state === 'done' && (y as { opened?: boolean }).opened && y.package) { void waitForStudio(y.package, set); void loadStudio(); return; }
        if (x.state === 'failed' && !x.result) toast.error([x.text, said(y.hint)].filter(Boolean).join(' ') || w().loadFailed);
        else if (x.result) { if (x.result.good || x.result.waiting) toast(x.result.waiting ? w().uploadChecking : w().uploadPassed); else toast.error(x.result.text || w().uploadRefused); }
        else if (x.state === 'done' && x.text) toast(x.text);
        void loadStudio();
    };
    return mine;
}

export function StudioButton({ org, taskId, code = '', name = '', own = false, url, mode = 'fix', primary = false, className }: {
    org: string; taskId: string; code?: string; name?: string; own?: boolean; url?: string; mode?: 'fix' | 'review'; primary?: boolean; className?: string;
}) {
    const t = w();
    const { list, state } = useStudio();
    const missing = studioMissing(state);
    const [busy, setBusy] = useState('');
    const mine = useTransfer(setBusy, () => w().fetchingToStudio);

    const go = async () => {
        if (busy) return;
        try {
            if (own && mode === 'fix') {
                const there = shotOfTask(list, taskId);
                if (there) { await openInStudio(there.package, setBusy); return; }
                setBusy(t.fetchingToStudio);
                const out = await call<{ id?: string }>('work.toStudio', taskId, `${(name || taskId).replace(/\.zip$/i, '')}.zip`, code);
                if (out?.id) mine.current = out.id; else setBusy('');
                return;
            }
            setBusy(t.fetchingToStudio);
            const out = await call<Out & Switch>('studio.review', { org: orgOr(org), taskId, ...(url ? { url } : {}), mode, code });
            if (out?.askSwitch) {
                setBusy('');
                if (await askSwitch(out, out.package || code)) await openInStudio(out.package, setBusy);
                return;
            }
            toast(out?.kept ? said(out) : t.reviewOpened(out?.package || code || taskId));
            await waitForStudio(out?.package || '', setBusy);
        } catch (e) {
            mine.current = '';
            setBusy('');
            showError(e);
        }
    };
    const label = mode === 'fix' ? t.fix : t.review;
    return (
        <button type="button" className={cx('btn dk-studio-btn', primary && 'btn-primary', className)} disabled={Boolean(busy || missing)} aria-busy={Boolean(busy) || undefined}
            title={missing || (mode === 'fix' ? t.fixInStudio : t.reviewInStudio)} onClick={() => void go()}>
            <Ic name={mode === 'fix' ? 'pencil' : 'eye'} />{busy || label}
        </button>
    );
}

type Task = { id: string; code: string; pkg: string; state: string; sub: { name: string } | null; size?: number };

/** The tasker's own task: the one button that takes it to its next step */
export function NextStep({ r }: { r: Task }) {
    const t = w();
    const { list, state } = useStudio();
    const [busy, setBusy] = useState('');
    const uploading = useRef(false);
    const mine = useTransfer(setBusy, () => (uploading.current ? w().uploading : w().fetchingToStudio));
    const found = shotOfTask(list, r.id);
    // returned to fix but the copy here is the old one (not a repair): fetch the returned version (main keeps the old copy aside)
    const stale = Boolean(found && r.state === 'fix' && !found.fix);
    const shot = stale ? null : found;
    // only a ZIP that was not handed in already goes up: never the one just uploaded or rejected again
    const canUpload = Boolean(shot?.zip && !shot.zip.verifying && !shot.handedIn);
    if (r.state === 'approved' || r.state === 'final') return <span className="dk-step is-done">✓ {t.done}</span>;
    const missing = studioMissing(state);
    if (missing && r.state !== 'review') {
        return <button type="button" className="btn dk-next" disabled title={missing}><Ic name="pencil" />{t.fixInStudio}</button>;
    }

    const act = async () => {
        if (busy) return;
        try {
            if (!shot) {
                uploading.current = false;
                setBusy(t.fetchingToStudio);
                const out = await call<{ id?: string }>('work.toStudio', r.id, `${(r.pkg || r.id).replace(/\.zip$/i, '')}.zip`, r.code);
                if (out?.id) mine.current = out.id; else setBusy('');
                return;
            }
            if (canUpload) {
                uploading.current = true;
                setBusy(t.uploading);
                const out = await call<{ id?: string }>('work.fromStudio', r.id, shot.package);
                if (out?.id) mine.current = out.id; else setBusy('');
                return;
            }
            await openInStudio(shot.package, setBusy);
        } catch (e) {
            mine.current = '';
            setBusy('');
            showError(e);
        }
    };
    // uploaded: waiting for review, and still open to fix in Studio. A newer ZIP that passed the check is offered here too: it
    // replaces the one waiting
    if (r.state === 'review') {
        return (
            <>
                <span className="dk-step is-wait"><Ic name="clock" />{t.waitingReview}</span>
                {(canUpload || (busy && uploading.current)) && (
                    <button type="button" className="btn btn-primary dk-next" disabled={Boolean(busy)} aria-busy={Boolean(busy) || undefined} title={t.uploadNewer} onClick={() => void act()}>
                        <Ic name="upload" />{busy || tr('desk.tasks.uploadPassedZip')}
                    </button>
                )}
                <StudioButton org="" taskId={r.id} code={r.code} name={r.pkg} own mode="fix" />
            </>
        );
    }
    const [icon, text] = !shot
        ? ['download', r.state === 'fix' ? t.fix : t.toStudio]
        : canUpload ? ['upload', tr('desk.tasks.uploadPassedZip')] : ['pencil', t.fix];
    const size = !shot && r.size ? ` · ${Math.max(1, Math.round(r.size / 1048576))} MB` : '';
    return (
        <button type="button" className="btn btn-primary dk-next" disabled={Boolean(busy)} aria-busy={Boolean(busy) || undefined} onClick={() => void act()}>
            <Ic name={icon} />{busy || `${text}${size}`}
        </button>
    );
}

/** "On this PC": the task's shot is in Studio here (and how its check went) */
export function OnThisPc({ taskId }: { taskId: string }) {
    const { list } = useStudio();
    const shot = shotOfTask(list, taskId);
    if (!shot) return null;
    const t = w();
    const score = shot.check && typeof shot.check.score === 'number' ? ` · ${shot.check.score}` : '';
    return <span className={cx('dk-chip dk-onpc', shot.zip && 'is-ok')} title={shot.package}><Ic name="cube" />{t.onThisPc}{score}{shot.zip ? ` · ${shot.zip.verifying ? t.zipVerifying : t.passedZip}` : ''}</span>;
}
