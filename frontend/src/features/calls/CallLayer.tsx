import { useEffect, useRef, useState, type ReactNode } from 'react';
import { t } from '../../shared/i18n/i18n';
import { useShared } from '../../shared/lib/hooks';
import { path } from '../../shared/lib/path';
import { useLive, useReconnect } from '../../shared/lib/live';
import { visit } from '../../app/router';
import { Avatar, cx, Ic } from '../../shared/ui/bits';
import { confirm, toast } from '../../shared/ui/overlay';
import { AddPeople } from './AddPeople';
import { LobbyAlerts, useRing } from './callAlerts';
import { AdmitButtons, CaptionsButton, copyLink, Elapsed, HostActions, LangSelect, MuteButtons } from './callControls';
import { act, sayCallError } from './callErrors';
import { okToSwitch } from './switchCall';
import { canAdd } from './callRules';
import { calls, useCalls } from './callStore';
import type { CallPerson, CallView } from './callTypes';
import { LiveCaptions } from './Captions';
import { showDesktop } from './desktopNotify';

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

    return (
        <section className={cx('call-dock', open && 'is-open')} aria-label={t('calls.voiceCall')}>
            <header className="call-bar">
                <button type="button" className="call-bar-main" onClick={() => setOpen(!open)} aria-expanded={open}>
                    <span className="call-live" aria-hidden="true" />
                    <span className="call-bar-text"><b>{title}</b><small>{active.connecting ? t('calls.connecting') : <>{room ? t('calls.meet.meeting') : t('calls.voiceCall')} · <Elapsed since={active.joinedAt} /></>}</small></span>
                    {asking > 0 && <span className="call-asking" title={t('calls.meet.asking', { n: asking })}>{asking}</span>}
                </button>
                <MuteButtons active={active} />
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
                                    <AdmitButtons account={p.id} />
                                </li>
                            ))}
                        </ul>
                    )}
                    <ul className="call-people">
                        {people.map((p) => (
                            <PersonRow key={p.id} p={p} talking={talking.has(p.id)} me={p.id === me} muted={p.id === me && active.muted}
                                host={Boolean(room && (room.hosts || [room.host]).includes(p.id))}
                                actions={room?.amHost && p.id !== me && p.state === 'joined' && !(room.hosts || [room.host]).includes(p.id) ? <HostActions account={p.id} name={p.name} /> : null} />
                        ))}
                    </ul>
                    <div className="call-tools">
                        {/* a room's meeting: only hosts ring people in (the server refuses anyone else) */}
                        {canAdd(call) && <button type="button" className="call-tool" onClick={() => setAdding(true)} disabled={!call}><Ic name="user-plus" />{t('calls.addPeople')}</button>}
                        <label className="call-tool call-lang" title={t('calls.myLanguageHint')}>
                            <span>{t('calls.myLanguage')}</span>
                            <LangSelect lang={lang} />
                        </label>
                        {call?.captionsAvailable && (
                            <CaptionsButton call={call} />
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
            if (!(await okToSwitch())) return;
            if (here) await calls().join(here.id); else await calls().start(conversationId);
        } catch (e) {
            sayCallError(e);
        } finally { setBusy(false); }
    };
    return (
        <button type="button" className={cx('ch-call', here && 'is-live')} disabled={busy} onClick={go}
            title={here ? t('calls.joinCall') : t('calls.startCall')} aria-label={here ? t('calls.joinCall') : t('calls.startCall')}>
            <Ic name="phone" />{here && <span>{t('calls.join')}</span>}
        </button>
    );
}
