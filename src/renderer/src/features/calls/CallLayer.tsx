import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { call, type AppInfo } from '../../shared/lib/bridge';
import { t } from '../../shared/i18n/i18n';
import { useShared } from '../../shared/lib/hooks';
import { path } from '../../shared/lib/path';
import { useLive, useReconnect } from '../../shared/lib/live';
import { visit } from '../../app/router';
import { Avatar, cx, Ic } from '../../shared/ui/bits';
import { showDesktop } from './desktopNotify';
import { confirm, Modal, toast } from '../../shared/ui/overlay';
import { usePeopleList } from '../chat/dialogs';
import { loadFailed } from '../chat/store';
import { CAPTIONS_GRACE_MS, calls, canAdd, captionsNote, newKnocks, useCalls, type Caption, type CallPerson, type CallView, type Lang } from './callStore';

/**
 * Voice calls on every page (mounted once in App, in the top window): the ringing card, and the call bar in the corner that
 * opens into the call panel (people, mute, deafen, add people, captions). The call keeps going while people move between pages.
 */
export function CallLayer() {
    const s = useShared();
    const studio = Boolean(s.me?.active);
    useEffect(() => {
        if (!studio) return;
        const store = calls();
        void store.refresh().then(() => store.resume());
    }, [studio]);
    useLive('call', (d) => { void calls().onLive(d); });
    useReconnect(() => calls().refresh());
    const enabled = useCalls((x) => x.enabled);
    const list = useCalls((x) => x.calls);
    const active = useCalls((x) => x.active);
    const full = useCalls((x) => x.full);
    const error = useCalls((x) => x.error);
    useEffect(() => {
        if (!error) return;
        toast.error(t(`calls.error.${error}`));
        calls().clearError();
    }, [error]);
    if (!studio || !enabled) return null;
    const ringing = list.filter((c) => c.me === 'ringing' && c.id !== active?.id);
    const current = active ? list.find((c) => c.id === active.id) : null;
    return (
        <>
            {ringing.length > 0 && <Incoming call={ringing[0]} me={s.me!.id} busy={Boolean(active)} />}
            {/* on the meeting's own page the full view has the controls; the dock comes back when browsing away */}
            {active && full !== active.id && <Dock call={current || null} me={s.me!.id} />}
            {current?.room?.amHost && <LobbyAlerts call={current} />}
        </>
    );
}

const others = (c: CallView, me: string) => c.people.filter((p) => p.id !== me);
const caller = (c: CallView) => c.people.find((p) => p.id === c.startedBy) || c.people[0];

/** Notes on Web Audio (no sound file): [start s, Hz] each, peak volume, length of one note */
function playTones(ctx: AudioContext, notes: readonly (readonly [number, number])[], peak: number, len: number) {
    const now = ctx.currentTime;
    for (const [i, f] of notes) {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, now + i);
        g.gain.exponentialRampToValueAtTime(peak, now + i + (len > 0.28 ? 0.03 : 0.02));
        g.gain.exponentialRampToValueAtTime(0.0001, now + i + len);
        o.connect(g).connect(ctx.destination);
        o.start(now + i);
        o.stop(now + i + len + 0.02);
    }
}

/** A short two-tone ring while a call rings here; stops when answered or gone */
function useRing(on: boolean) {
    useEffect(() => {
        if (!on) return;
        let ctx: AudioContext | null = null;
        try { ctx = new AudioContext(); } catch { return; }
        const beep = () => { if (ctx && ctx.state !== 'closed') playTones(ctx, [[0, 660], [0.35, 880]], 0.08, 0.3); };
        beep();
        const timer = setInterval(beep, 2200);
        return () => { clearInterval(timer); void ctx?.close(); };
    }, [on]);
}

/** A short two-note chime: someone asks to join the meeting (hosts) */
function chime() {
    let ctx: AudioContext | null = null;
    try { ctx = new AudioContext(); } catch { return; }
    playTones(ctx, [[0, 880], [0.18, 1175]], 0.07, 0.25);
    setTimeout(() => void ctx?.close(), 800);
}

/** Ask the browser for notifications (call from a click): hosts hear about people asking to join while in another tab */
export function askAlerts() {
    try {
        if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
    } catch { /* not supported */ }
}

/**
 * Waiting-room alerts for hosts: a short sound and (if the browser allows) a notification, once for each person each time
 * they ask to join (asking again after leaving the lobby counts anew)
 */
function LobbyAlerts({ call }: { call: CallView }) {
    const before = useRef<Set<string>>(new Set((call.room?.waiting || []).map((p) => p.id)));
    const waiting = call.room?.waiting || [];
    const ids = waiting.map((p) => p.id).join(',');
    // biome-ignore lint/correctness/useExhaustiveDependencies: ids (the waiting people as a string) stands for waiting, which is a new array each render
    useEffect(() => {
        const now = waiting.map((p) => p.id);
        const fresh = newKnocks(before.current, now);
        before.current = new Set(now);
        if (!fresh.length) return;
        chime();
        for (const id of fresh) {
            const p = waiting.find((x) => x.id === id);
            showDesktop(t('calls.meet.alertTitle'), t('calls.meet.alertBody', { name: p?.name || '—', title: call.room?.title || t('calls.meet.untitled') }), `m3d-knock-${call.id}-${id}-${Date.now()}`, () => {
                window.focus();
                if (call.room?.code) void visit(path`/meet/${call.room.code}`);
            });
        }
    }, [ids]);
    return null;
}

function Incoming({ call, me, busy }: { call: CallView; me: string; busy: boolean }) {
    useRing(true);
    const from = caller(call);
    const more = others(call, me).length - 1;
    const room = call.room || null;
    const [working, setWorking] = useState(false);
    // the ringing card takes the focus (it is an alert dialog): Enter answers, Tab reaches Decline
    const accept = useRef<HTMLButtonElement>(null);
    useEffect(() => { accept.current?.focus({ preventScroll: true }); }, [call.id]);
    // the app in the tray or behind another window: a desktop note and the taskbar flashing (once per call)
    useEffect(() => {
        showDesktop(room ? room.title || t('calls.meet.untitled') : from?.name || t('calls.incoming'), room ? t('calls.meet.started') : t('calls.incoming'), `m3d-ring-${call.id}`, () => {});
    }, [call.id]);
    const answer = async () => {
        setWorking(true);
        try {
            await calls().join(call.id);
            // a meeting room's meeting: its page shows the meeting
            if (room?.code) void visit(path`/meet/${room.code}`);
        } catch { toast.error(t('calls.error.connect')); } finally { setWorking(false); }
    };
    return (
        <div className="call-ring" role="alertdialog" aria-label={room ? t('calls.meet.started') : t('calls.incoming')}>
            <Avatar person={from} className="call-av is-ringing" />
            <div className="call-ring-text">
                <b>{room ? room.title || t('calls.meet.untitled') : from?.name}</b>
                <small>{room ? t('calls.meet.startedBy', { name: from?.name || '—' }) : more > 0 ? t('calls.incomingGroup', { n: more }) : t('calls.incoming')}</small>
                {busy && <small className="call-note">{t('calls.answerEndsCurrent')}</small>}
            </div>
            <button ref={accept} type="button" className="call-btn is-accept" disabled={working} onClick={answer} aria-label={room ? t('calls.join') : t('calls.answer')} title={room ? t('calls.join') : t('calls.answer')}><Ic name="phone" /></button>
            <button type="button" className="call-btn is-end" disabled={working} onClick={() => calls().decline(call.id)} aria-label={t('calls.decline')} title={t('calls.decline')}><Ic name="phone-off" /></button>
        </div>
    );
}

export function useElapsed(since: number) {
    const [now, setNow] = useState(Date.now());
    useEffect(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);
    const s = Math.max(0, Math.floor((now - since) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
/** The call's time (m:ss): its own small part, so the second ticking re-renders only these few characters, not the dock */
export function Elapsed({ since }: { since: number }) {
    return <>{useElapsed(since)}</>;
}
/** Captions of the call I'm in, read from the store here: a new line re-renders this panel only */
export function LiveCaptions(p: Omit<Parameters<typeof Captions>[0], 'captions'>) {
    const captions = useCalls((x) => x.captions);
    return <Captions captions={captions} {...p} />;
}

function Dock({ call, me }: { call: CallView | null; me: string }) {
    const active = useCalls((x) => x.active)!;
    const lang = useCalls((x) => x.lang);
    const [open, setOpen] = useState(true);
    const [adding, setAdding] = useState(false);
    const people = call ? call.people : [];
    const talking = new Set(active.speaking);
    const room = call?.room || null;
    const waiting = room?.waiting || [];
    const title = !call ? t('calls.connecting') : room ? room.title || t('calls.meet.untitled') : others(call, me).map((p) => p.name).join(', ') || t('calls.onlyYou');
    // someone asks to join: the host sees the panel open
    const asking = waiting.length;
    useEffect(() => { if (asking) setOpen(true); }, [asking]);
    useEffect(() => { if (active.soundBlocked) setOpen(true); }, [active.soundBlocked]);
    const store = calls();
    const act = (f: () => Promise<unknown>) => () => { f().catch((e: Error) => toast.error(t(`calls.error.${errorKey(e.message)}`))); };

    return (
        <section className={cx('call-dock', open && 'is-open')} aria-label={t('calls.voiceCall')}>
            <header className="call-bar">
                <button type="button" className="call-bar-main" onClick={() => setOpen(!open)} aria-expanded={open}>
                    <span className="call-live" aria-hidden="true" />
                    <span className="call-bar-text"><b>{title}</b><small>{active.connecting ? t('calls.connecting') : <>{room ? t('calls.meet.meeting') : t('calls.voiceCall')} · <Elapsed since={active.joinedAt} /></>}</small></span>
                    {asking > 0 && <span className="call-asking" title={t('calls.meet.asking', { n: asking })}>{asking}</span>}
                </button>
                <button type="button" className={cx('call-btn', active.muted && 'is-off')} onClick={act(store.toggleMute)} aria-pressed={active.muted} aria-label={active.muted ? t('calls.unmute') : t('calls.mute')} title={active.muted ? t('calls.unmute') : t('calls.mute')}><Ic name={active.muted ? 'mic-off' : 'mic'} /></button>
                <button type="button" className={cx('call-btn', active.deafened && 'is-off')} onClick={act(store.toggleDeafen)} aria-pressed={active.deafened} aria-label={active.deafened ? t('calls.undeafen') : t('calls.deafen')} title={active.deafened ? t('calls.undeafen') : t('calls.deafen')}><Ic name="headphones" /></button>
                <button type="button" className="call-btn is-end" onClick={act(store.leave)} aria-label={t('calls.leave')} title={t('calls.leave')}><Ic name="phone-off" /></button>
            </header>
            {open && (
                <div className="call-panel">
                    {active.soundBlocked && (
                        <div className="call-tools">
                            <button type="button" className="call-tool is-primary" onClick={() => void store.startSound()}><Ic name="headphones" />{t('calls.turnOnSound')}</button>
                        </div>
                    )}
                    {room?.amHost && waiting.length > 0 && (
                        <ul className="call-lobby" aria-label={t('calls.meet.lobby')}>
                            {waiting.map((p) => (
                                <li key={p.id} className="call-person">
                                    <Avatar person={p} className="call-av" />
                                    <span className="call-person-name">{p.name}<small> · {t('calls.meet.wantsToJoin')}</small></span>
                                    <button type="button" className="call-tool is-primary" onClick={act(() => store.host('admit', { account: p.id, allow: true }))}>{t('calls.meet.admit')}</button>
                                    <button type="button" className="call-tool" onClick={act(() => store.host('admit', { account: p.id, allow: false }))}>{t('calls.meet.deny')}</button>
                                </li>
                            ))}
                        </ul>
                    )}
                    <ul className="call-people">
                        {people.map((p) => (
                            <PersonRow key={p.id} p={p} talking={talking.has(p.id)} me={p.id === me} muted={p.id === me && active.muted}
                                host={Boolean(room && (room.hosts || [room.host]).includes(p.id))}
                                actions={room?.amHost && p.id !== me && p.state === 'joined' && !(room.hosts || [room.host]).includes(p.id) ? (
                                    <>
                                        <button type="button" className="call-mini" onClick={act(() => store.host('mute', { account: p.id }))} title={t('calls.meet.muteThem')} aria-label={t('calls.meet.muteThem')}><Ic name="mic-off" /></button>
                                        <button type="button" className="call-mini" onClick={act(async () => { if (await confirm(t('calls.meet.removeConfirm', { name: p.name }), { danger: true, ok: t('calls.meet.remove') })) await store.host('remove', { account: p.id }); })} title={t('calls.meet.remove')} aria-label={t('calls.meet.remove')}><Ic name="x" /></button>
                                    </>
                                ) : null} />
                        ))}
                    </ul>
                    <div className="call-tools">
                        {/* a room's meeting: only hosts ring people in (the server refuses anyone else) */}
                        {canAdd(call) && <button type="button" className="call-tool" onClick={() => setAdding(true)} disabled={!call}><Ic name="user-plus" />{t('calls.addPeople')}</button>}
                        <label className="call-tool call-lang" title={t('calls.myLanguageHint')}>
                            <span>{t('calls.myLanguage')}</span>
                            <select value={lang} onChange={(e) => { void store.setLang(e.target.value as Lang).catch(() => toast.error(t('common.thatDidNotWorkPlease'))); }}>
                                <option value="zh">中文</option>
                                <option value="en">English</option>
                            </select>
                        </label>
                        {call?.captionsAvailable && (
                            <button type="button" className={cx('call-tool', call.captions && 'is-on')} aria-pressed={call.captions} onClick={act(() => store.setCaptions(!call.captions))}>
                                <Ic name="captions" />{call.captions ? t('calls.captionsOn') : t('calls.captionsOff')}
                            </button>
                        )}
                    </div>
                    {room && (
                        <div className="call-tools">
                            {room.code && <a className="call-tool" href={path`/meet/${room.code}`}><Ic name="grid" />{t('calls.meet.openFull')}</a>}
                            <button type="button" className="call-tool" onClick={() => copyLink(room.code)}><Ic name="link" />{t('calls.meet.copyLink')}</button>
                            {room.amHost && (
                                <>
                                    <button type="button" className={cx('call-tool', room.locked && 'is-on')} aria-pressed={room.locked} onClick={act(() => store.host('lock', { on: !room.locked }))}>
                                        <Ic name="lock" />{room.locked ? t('calls.meet.locked') : t('calls.meet.lock')}
                                    </button>
                                    <button type="button" className="call-tool is-danger" onClick={act(async () => { if (await confirm(t('calls.meet.endConfirm'), { danger: true, ok: t('calls.meet.endForAll') })) await store.host('end'); })}>{t('calls.meet.endForAll')}</button>
                                </>
                            )}
                        </div>
                    )}
                    {call?.captions && <LiveCaptions people={people} lang={lang} live={Boolean(call.captionsLive)} />}
                </div>
            )}
            {adding && call && <AddPeople call={call} me={me} onClose={() => setAdding(false)} />}
        </section>
    );
}

export const errorKey = (m: string) => (['presenting', 'device', 'full', 'captions busy', 'captions off', 'too many calls', 'busy', 'notfound', 'locked', 'nothost', 'notin', 'notwaiting', 'too many tries', 'too many rooms', 'toomanyrooms', 'not allowed', 'person not found', 'toolong', 'slowdown'].includes(m) ? m.replace(/ /g, '-') : 'failed');

/** The meeting's link, copied for sharing */
export function copyLink(code: string) {
    // the site's own address (the window's origin is app://m3d, which nobody else can open)
    void call<AppInfo>('app.info').then((info) => (info?.site || '').replace(/\/+$/, ''), () => '').then((site) => {
        if (!site) { toast.error(t('common.thatDidNotWorkPlease')); return; }
        const url = `${site}/meet/${encodeURIComponent(code)}`;
        navigator.clipboard?.writeText(url).then(() => toast(t('calls.meet.linkCopied')), () => toast.error(t('common.thatDidNotWorkPlease')));
    });
}

function PersonRow({ p, talking, me, muted, host, actions }: { p: CallPerson; talking: boolean; me: boolean; muted: boolean; host?: boolean; actions?: ReactNode }) {
    return (
        <li className={cx('call-person', talking && 'is-talking', p.state === 'ringing' && 'is-ringing')}>
            <Avatar person={p} className="call-av" />
            <span className="call-person-name">{p.name}{me && <small> · {t('calls.you')}</small>}{host && <small> · {t('calls.meet.host')}</small>}</span>
            <small className="call-person-state">
                {p.state === 'ringing' ? t('calls.ringing') : p.lang ? (p.lang === 'en' ? 'EN' : '中') : ''}
                {muted && <Ic name="mic-off" />}
            </small>
            {actions}
        </li>
    );
}

/** Captions: newest at the bottom; each line in the reader's language (the translation), the speaker's own words beneath */
export function Captions({ captions, people, lang, live, className }: { captions: Caption[]; people: CallPerson[]; lang: Lang; live: boolean; className?: string }) {
    const box = useRef<HTMLDivElement>(null);
    // shown while captions are on: after a while with no captions worker and no line, say none will come
    const [shownAt] = useState(() => Date.now());
    const [now, setNow] = useState(shownAt);
    useEffect(() => {
        if (live || captions.length) return;
        const id = setTimeout(() => setNow(Date.now()), CAPTIONS_GRACE_MS - (Date.now() - shownAt) + 50);
        return () => clearTimeout(id);
    }, [live, captions.length, shownAt]);
    const note = captionsNote(captions.length, live, now - shownAt);
    // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls down when new captions arrive (a trigger, not read)
    useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight }); }, [captions]);
    const names = useMemo(() => new Map(people.map((p) => [p.id, p.name])), [people]);
    return (
        <div className={cx('call-captions', className)} ref={box} aria-live="polite">
            {note === 'waiting' && <p className="call-captions-none">{t('calls.captionsWaitingIn', { lang: t(lang === 'en' ? 'calls.langEn' : 'calls.langZh') })}</p>}
            {note === 'noService' && <p className="call-captions-none is-bad" role="status">{t('calls.captionsNoService')}</p>}
            {captions.map((c) => {
                const mine = c.lang === lang;
                const main = mine || !c.translation ? c.text : c.translation;
                return (
                    <p key={c.key} className={cx('call-caption', !c.final && 'is-partial')}>
                        <b>{names.get(c.speaker) || '—'}</b>
                        <span>{main}</span>
                        {!mine && c.translation && <small>{c.text}</small>}
                    </p>
                );
            })}
        </div>
    );
}

/** Add people to the call: studio people from the chat directory (the server checks again who may be added) */
export function AddPeople({ call, me, onClose }: { call: CallView; me: string; onClose: () => void }) {
    const { people: d, failed, retry } = usePeopleList();
    const [q, setQ] = useState('');
    const [picked, setPicked] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);
    const inCall = new Set(call.people.map((p) => p.id));
    const rows = (d?.people || [])
        .filter((p) => p.id !== me && !inCall.has(p.id) && !p.groups.some((g) => g.kind === 'client'))
        .filter((p) => !q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase()));
    const flip = (id: string) => setPicked((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
    const add = async () => {
        setBusy(true);
        try {
            await calls().invite(picked);
            onClose();
        } catch (e) {
            toast.error(t(`calls.error.${errorKey((e as Error).message)}`));
        } finally { setBusy(false); }
    };
    return (
        <Modal title={t('calls.addPeople')} onClose={onClose} className="call-add">
            <input type="search" className="call-add-search" autoFocus value={q} placeholder={t('calls.searchPeople')} aria-label={t('calls.searchPeople')} onChange={(e) => setQ(e.target.value)} />
            <ul className="call-add-list">
                {!d && !failed && <li className="call-add-none">{t('calls.loading')}</li>}
                {failed && <li className="call-add-none" role="alert">{loadFailed()} <button type="button" className="call-tool" onClick={retry}>{t('chat.dialogs.retryLoadingContacts')}</button></li>}
                {d && !rows.length && <li className="call-add-none">{q.trim() ? t('chat.dialogs.noOneMatchesThatName') : t('calls.nobodyToAdd')}</li>}
                {rows.map((p) => (
                    <li key={p.id}>
                        <label className="call-add-row">
                            <input type="checkbox" checked={picked.includes(p.id)} onChange={() => flip(p.id)} />
                            <Avatar person={p} className="call-av" />
                            <span>{p.name}<small>{p.group}</small></span>
                        </label>
                    </li>
                ))}
            </ul>
            <div className="call-add-foot">
                <button type="button" className="call-tool" onClick={onClose}>{t('common.cancel')}</button>
                <button type="button" className="call-tool is-primary" disabled={!picked.length || busy} onClick={add}>{t('calls.ringThem', { n: picked.length })}</button>
            </div>
        </Modal>
    );
}

/** The call button in a direct chat's header: call, or join the call running in this chat */
export function CallButton({ conversationId, otherIsClient }: { conversationId: string; otherIsClient: boolean }) {
    const enabled = useCalls((x) => x.enabled);
    const list = useCalls((x) => x.calls);
    const activeId = useCalls((x) => x.active?.id || '');
    const [busy, setBusy] = useState(false);
    useEffect(() => { void calls().refresh(); }, []);
    if (!enabled || otherIsClient) return null;
    const here = list.find((c) => c.conversationId === conversationId);
    if (here && here.id === activeId) return null;
    const go = async () => {
        setBusy(true);
        try {
            if (here) await calls().join(here.id); else await calls().start(conversationId);
        } catch (e) {
            toast.error(t(`calls.error.${errorKey((e as Error).message)}`));
        } finally { setBusy(false); }
    };
    return (
        <button type="button" className={cx('ch-call', here && 'is-live')} disabled={busy} onClick={go}
            title={here ? t('calls.joinCall') : t('calls.startCall')} aria-label={here ? t('calls.joinCall') : t('calls.startCall')}>
            <Ic name="phone" />{here && <span>{t('calls.join')}</span>}
        </button>
    );
}
