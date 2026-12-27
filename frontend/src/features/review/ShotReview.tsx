// Reviewing one upload inside the app: the comparison video on the left, the decision on the right, by the website's rules
// (review.open, review.lock and review.decide: backend/team/decide.js). The address names the shot, so back, forward and a
// reload work. What is written is kept until it is sent (drafts.ts): leaving the screen never loses it, so nothing is asked then.
import { useEffect, useRef, useState } from 'react';
import { call } from '../../shared/lib/bridge';
import { errorText } from '../../shared/lib/errorText';
import { fmtTime, fmtTimeFull } from '../../shared/lib/format';
import { useEvent, useMounted } from '../../shared/lib/hooks';
import { w } from '../../shared/i18n/words';
import { go } from '../../app/router';
import { cx, Ic } from '../../shared/ui/bits';
import { confirm, toast } from '../../shared/ui/overlay';
import { SeekContext, ShotHistory } from '../../shared/ui/review';
import { Loading } from '../../shared/ui/ScreenState';
import { account } from '../session/session';
import { Decision, type Failure } from './Decision';
import { carryDraft, draftKey, dropDraft, openDraft, saveDraft } from './drafts';
import { Marker, takeFrame, type Frame } from './Marker';
import { notOurs, Player, typingIn, type PlayerHandle } from './Player';
import { loadReview, reviewList, useReviewList } from './review';
import { asksThird, canBeNoAttempt, clock, closedWhy, doubts, firstDraft, isDecided, LIST, markTime, MAX_MARKS, nextShot, shotHref, timesIn, withMark, type Doubts } from './rules';
import type { Draft, DraftMark, Upload, Which } from './types';
import { useLock } from './useLock';
import { useUploadMenu } from './UploadMenu';

const back = () => void go(LIST);
const statusOf = (e: unknown) => (e as { status?: number } | null)?.status ?? 0;
const sameDraft = (a: Draft, b: Draft) => a.note === b.note && a.notAttempt === b.notAttempt && !a.marks.length && !b.marks.length && [...a.reasons].sort().join() === [...b.reasons].sort().join();

export function ShotReview({ desk, taskId }: Which) {
    const t = w();
    const me = account()?.id || '';
    const alive = useMounted();
    const [got, setGot] = useState<{ p: Upload; draft: Draft } | null>(null);
    const [failed, setFailed] = useState<{ text: string; gone: boolean } | null>(null);
    const load = async () => {
        setFailed(null);
        try {
            const p = await call<Upload>('review.open', desk, taskId);
            const draft = (await openDraft(me, p)) ?? firstDraft(p);
            if (alive()) setGot({ p, draft });
        } catch (e) {
            if (!alive()) return;
            const gone = statusOf(e) === 404;
            // the shot on screen stays (with what was written) when only the connection failed
            if (got && !gone) { toast.error(errorText(e)); return; }
            setGot(null);
            setFailed({ text: errorText(e), gone });
        }
    };
    const first = useRef(load);
    useEffect(() => { void first.current(); }, []);
    useEvent('keydown', (e) => { if (!got && e.key === 'Escape' && !notOurs(e)) { e.preventDefault(); back(); } });

    // a new version or decision is a new screen
    if (got) return <Opened key={`${got.p.submission}|${got.p.stamp}`} p={got.p} written={got.draft} me={me} onAgain={load} />;
    return (
        <main id="main" className="dk-main dk-review">
            <button type="button" className="btn" onClick={back}><Ic name="arrow-left" />{t.rvBack}</button>
            {failed ? (
                <p className="dk-banner is-bad" role="alert">{failed.text}{!failed.gone && <button type="button" className="btn btn-small" onClick={() => void load()}>{t.retry}</button>}</p>
            ) : <Loading />}
        </main>
    );
}

/** What is asked before approving a shot that has something against it */
function question(d: Doubts) {
    const t = w();
    return [d.redline && t.rvAskRedline, d.types.length > 0 && t.rvAskTypes(d.types), d.marks > 0 && t.rvAskMarks(d.marks), d.warnings > 0 && t.rvAskWarnings(d.warnings), t.rvAskApprove].filter(Boolean).join('\n');
}

function Opened({ p, written, me, onAgain }: { p: Upload; written: Draft; me: string; onAgain: () => Promise<void> }) {
    const t = w();
    const alive = useMounted();
    const player = useRef<PlayerHandle>(null);
    const heading = useRef<HTMLHeadingElement>(null);
    const [draft, setDraft] = useState(written);
    const change = (part: Partial<Draft>) => { setFailure(null); setDraft((d) => ({ ...d, ...part })); };
    const [changing, setChanging] = useState(false);
    const [large, setLarge] = useState(false);
    const [frame, setFrame] = useState<Frame | null>(null);
    const [saving, setSaving] = useState(false);
    const [failure, setFailure] = useState<Failure | null>(null);
    const closed = closedWhy(p, changing);
    // a waiting shot is taken when it is opened, a decided one only when its decision is to be changed
    const lock = useLock({ p, on: p.lock || (changing && p.canLock), playing: () => { const v = player.current?.video(); return Boolean(v && !v.paused); } });
    const off = Boolean(lock.by) || lock.newer || lock.left;
    const { busy, menu, look } = useUploadMenu(p, { file: true, fix: p.desk === 'team' && p.canFix });

    // ---------- what is written, kept until it is sent ----------
    const key = draftKey(me, p);
    const sent = useRef(false);
    // biome-ignore lint/correctness/useExhaustiveDependencies: saves when what is written changes
    useEffect(() => {
        if (sent.current || draft === written) return;
        if (sameDraft(draft, firstDraft(p))) dropDraft(key); else saveDraft(key, draft);
    }, [draft]);
    // a newer version is up: the note goes along to it, however this screen is left
    // biome-ignore lint/correctness/useExhaustiveDependencies: as above
    useEffect(() => { if (lock.newer && !sent.current && !sameDraft(draft, firstDraft(p))) carryDraft(me, p, draft); }, [lock.newer, draft]);
    const again = () => {
        setFailure(null);
        if (!sameDraft(draft, firstDraft(p))) carryDraft(me, p, draft);
        void onAgain();
    };
    const setChange = (on: boolean) => {
        setFailure(null);
        setChanging(on);
        const was = firstDraft(p);
        // taking an approval back needs its own words, not the ones it was approved with; given up: the decision as it stands
        if (on && p.review?.status === 'approved' && draft.note === was.note) setDraft({ ...draft, note: '' });
        if (!on) setDraft({ ...draft, note: draft.note.trim() ? draft.note : was.note, reasons: was.reasons, notAttempt: was.notAttempt });
    };

    // ---------- marked frames ----------
    const mark = async () => {
        if (draft.marks.length >= MAX_MARKS) { toast.error(t.rvMarksFull(MAX_MARKS)); return; }
        const v = player.current?.video();
        if (!v?.videoWidth) { toast.error(t.rvVideoFailed); return; }
        const taken = await takeFrame(v, p.fps);
        if (alive()) setFrame(taken);
    };
    const addMark = (m: DraftMark) => { setFrame(null); change({ marks: [...draft.marks, m], note: withMark(draft.note, m) }); };
    // the drawing exists only here: asked before it goes
    const removeMark = async (m: DraftMark) => {
        if (await confirm(t.rvMarkRemoveAsk(clock(m.t)), { ok: t.rvRemove, danger: true })) setDraft((d) => ({ ...d, marks: d.marks.filter((x) => x !== m) }));
    };

    // ---------- approve, or return ----------
    async function decide(status: 'approved' | 'rejected') {
        if (saving) return;
        setFailure(null);
        if (status === 'rejected') {
            if (asksThird(p) && !(await confirm(t.rvAskThird, { ok: t.rvReturn, danger: true }))) return;
        } else {
            const d = doubts(p, draft);
            if (d && !(await confirm(question(d), { ok: t.rvApprove, danger: d.redline }))) return;
        }
        setSaving(true);
        try {
            const { note, reasons, marks, notAttempt } = draft;
            const out = await call<{ message: string }>('review.decide', p.desk, p.taskId, {
                status, note: note.trim(), reasons, marks, submission: p.submission, stamp: p.stamp, notAttempt: status === 'rejected' && canBeNoAttempt(p) && notAttempt
            });
            sent.current = true;
            dropDraft(key);
            // the next shot opens at once: a way back to this one, for a decision made by mistake
            toast(out.message || t.rvSaved, <button type="button" className="dk-link" onClick={() => void go(shotHref(p))}>{t.rvOpenAgain}</button>);
        } catch (e) {
            const text = errorText(e);
            // the screen was left meanwhile: said wherever the person is now (what was written is kept)
            if (!alive()) { toast.error(`${p.code || p.shot}: ${text}`); return; }
            setSaving(false);
            setFailure({ text, again: [404, 409].includes(statusOf(e)) });
            return;
        }
        const next = await following(p);
        if (alive()) void go(next ? shotHref(next) : LIST, { replace: true });
    }

    useEffect(() => {
        // the shot's name is read first, unless the person is already somewhere else (the menu on the left)
        const at = document.activeElement;
        if (!at || at === document.body || at.closest('#main')) heading.current?.focus({ preventScroll: true });
    }, []);
    useEvent('keydown', (e) => {
        if (e.key !== 'Escape' || notOurs(e)) return;
        e.preventDefault();
        // out of the field first, then the large picture, then the list
        if (typingIn(e.target)) heading.current?.focus({ preventScroll: true });
        else if (large) setLarge(false);
        else back();
    });

    const strip = lock.left ? { text: t.rvGone, bad: true, button: { text: t.rvBack, run: back } }
        : lock.newer ? { text: t.rvNewer, bad: true, button: { text: t.rvLoadNew, run: again } }
            : lock.by ? { text: lock.taken ? t.rvTaken(lock.by) : t.rvBusy(lock.by), button: p.canTake ? { text: t.rvTake, run: lock.take } : null }
                : lock.lapse ? { text: lock.lapse === 'gone' ? t.rvLapsed : t.rvLapseSoon, button: null } : null;
    const state = p.appeal || !p.review ? 'pending' : p.review.status;
    const video = p.compare || p.source;
    // without a comparison video the result itself is seen in Studio only
    const inStudio = !p.compare && <button type="button" className="btn btn-small" disabled={look.off} title={look.title} onClick={look.go}><Ic name="eye" />{t.reviewInStudio}</button>;
    const ticks = [...new Set([...[...(p.review?.marks ?? []), ...draft.marks].map((m) => m.t), ...timesIn(draft.note)])];
    // the site's next one, or (that is a general task, which opens only there) the next shot of the list
    const list = useReviewList();
    const next = p.next ?? nextShot(null, list, p);

    return (
        <main id="main" className={cx('dk-main rv-shot', large && 'is-large')}>
            <header className="rv-head">
                <button type="button" className="btn btn-icon" aria-label={t.rvBack} title={t.rvBack} onClick={back}><Ic name="arrow-left" /></button>
                <div className="rv-title">
                    <h1 ref={heading} tabIndex={-1}>{p.code || p.shot}</h1>
                    <span className={cx('dk-chip', `is-${state}`)}>{t.reviewTabs[state] || state}</span>
                    {p.appeal && <span className="dk-chip is-warn">{t.rvSecondCheck}</span>}
                    {p.test && <span className="dk-chip">{t.rvTest}</span>}
                    <p className="dk-muted" title={fmtTimeFull(p.at)}>{[p.project, `v${p.revision}`, t.rvMadeBy(p.worker), t.rvUploaded(fmtTime(p.at)), p.fixedBy && t.rvFixedBy(p.fixedBy)].filter(Boolean).join(' · ')}</p>
                    {busy && <p className="dk-muted" role="status">{busy}</p>}
                </div>
                <div className="rv-head-side">
                    {p.left > 0 && <span className="dk-muted">{t.rvLeft(p.left)}</span>}
                    {next && <button type="button" className="btn btn-quiet" title={t.rvSkipTitle} onClick={() => void go(shotHref(next))}>{t.rvSkip}<Ic name="chevron" /></button>}
                    {menu}
                </div>
            </header>
            {strip && (
                <div className={cx('dk-banner rv-strip', strip.bad && 'is-bad')} role={strip.bad ? 'alert' : 'status'}>
                    <span>{strip.text}</span>
                    {strip.button && <button type="button" className="btn btn-small" onClick={strip.button.run}>{strip.button.text}</button>}
                </div>
            )}
            <SeekContext.Provider value={(to) => player.current?.jump(to)}>
                <div className="rv-body">
                    <div className="rv-look">
                        {video ? (
                            <Player ref={player} src={video} name={p.compare ? t.rvCompareVideo : t.rvSourceVideo} note={inStudio && <>{t.rvOnlySource} {inStudio}</>} fps={p.fps} ticks={ticks} large={large} onLarge={() => setLarge(!large)}>
                                {!closed && <button type="button" className="btn btn-small" onClick={() => void mark()}><Ic name="pencil" />{t.rvMarkFrame}</button>}
                            </Player>
                        ) : <p className="rv-box">{t.rvNoVideo} {inStudio}</p>}
                        <ShotHistory h={p.history} />
                    </div>
                    <aside className="rv-side" aria-label={t.rvDecision}>
                        <Decision p={p} draft={draft} onChange={change} changing={changing} onChanging={setChange} off={off} saving={saving} failure={failure}
                            time={() => markTime(player.current?.time() ?? 0, p.fps)} onJump={(to) => player.current?.jump(to)} onRemoveMark={(m) => void removeMark(m)} onDecide={(s) => void decide(s)} onAgain={again} />
                    </aside>
                </div>
            </SeekContext.Provider>
            {frame && <Marker frame={frame} onSave={addMark} onClose={() => setFrame(null)} />}
        </main>
    );
}

/** The shot to open after a decision, by the list as it is now. null: the list itself (nothing waits, or an earlier decision was changed) */
async function following(p: Upload): Promise<Which | null> {
    const asked = Date.now();
    await Promise.race([loadReview(), new Promise((done) => { setTimeout(done, 5000); })]);
    if (isDecided(p)) return null;
    const { status, items, more, loadedAt } = reviewList.get();
    const known = loadedAt >= asked && (status === 'pending' || status === 'all');
    return known ? nextShot(p.next, { items, more }, p) : p.next;
}
