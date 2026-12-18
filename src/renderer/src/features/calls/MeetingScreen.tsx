import { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '../../shared/i18n/i18n';
import { Avatar, cx, Ic } from '../../shared/ui/bits';
import { confirm, Modal, toast } from '../../shared/ui/overlay';
import { AddPeople, askAlerts, Captions, copyLink, errorKey, useElapsed } from './CallLayer';
import { calls, unreadChat, useCalls, type CallPerson, type CallView, type ChatMessage, type Lang } from './callStore';
import { clock } from './meetingNotes';

/**
 * A meeting room's meeting on its own page (/meet/<code>) while I'm in it: everyone as a tile (speaking ring, microphone off,
 * host badges), the shared screen large, the waiting room for hosts, captions in a large area, and the controls. The corner
 * dock (CallLayer) steps aside meanwhile and comes back when I browse to another page; the meeting goes on either way.
 */
export function MeetingScreen({ call, me }: { call: CallView; me: string }) {
    const active = useCalls((x) => x.active);
    const lang = useCalls((x) => x.lang);
    const captions = useCalls((x) => x.captions);
    const [adding, setAdding] = useState(false);
    const [more, setMore] = useState(false);
    const [leaving, setLeaving] = useState(false);
    const [chatOpen, setChatOpen] = useState(false);
    const chat = useCalls((x) => x.chat);
    const chatRead = useCalls((x) => x.chatRead);
    const unread = chatOpen ? 0 : unreadChat(chat, chatRead, me);
    // a message while the chat is closed: a short note with who wrote it (the Chat button counts them too)
    const lastShown = useRef(0);
    useEffect(() => {
        const last = chat[chat.length - 1];
        if (!last || last.n <= lastShown.current) return;
        const first = lastShown.current === 0;
        lastShown.current = last.n;
        if (!chatOpen && !first && last.by.id !== me) toast(`${last.by.name}: ${last.text.length > 80 ? `${last.text.slice(0, 80)}…` : last.text}`);
    }, [chat, chatOpen, me]);
    const [canAlert, setCanAlert] = useState(() => typeof Notification !== 'undefined' && Notification.permission === 'default');
    const store = calls();
    useEffect(() => {
        store.setFull(call.id);
        return () => store.setFull('');
    }, [store, call.id]);
    const elapsed = useElapsed(active?.joinedAt || Date.now());
    if (!active) return null;
    const room = call.room!;
    const hosts = new Set(room.hosts || [room.host]);
    const talking = new Set(active.speaking);
    const mutedOthers = new Set(active.mutedIds || []);
    const waiting = room.waiting || [];
    const screenBy = active.screen ? (active.sharing ? me : active.screen) : '';
    const presenter = call.people.find((p) => p.id === screenBy);
    const act = (f: () => Promise<unknown>) => () => { f().catch((e: Error) => toast.error(t(`calls.error.${errorKey(e.message)}`))); };
    const langSelect = (
        <select value={lang} aria-label={t('calls.myLanguage')} onChange={(e) => { void store.setLang(e.target.value as Lang).catch(() => toast.error(t('common.thatDidNotWorkPlease'))); }}>
            <option value="zh">中文</option>
            <option value="en">English</option>
        </select>
    );
    // phones and tablets can't share a screen (the browser has no screen picker there): no button that can only fail
    const share = room.amHost && canShareScreen() ? (
        <button type="button" className={cx('call-tool', active.sharing && 'is-on')} aria-pressed={Boolean(active.sharing)} onClick={act(store.toggleScreen)}
            disabled={Boolean(active.screen && !active.sharing)} title={active.screen && !active.sharing ? t('calls.error.presenting') : undefined}>
            <Ic name="video" />{active.sharing ? t('calls.meet.stopSharing') : t('calls.meet.shareScreen')}
        </button>
    ) : null;
    const hostTools = room.amHost ? (
        <>
            <button type="button" className="call-tool" onClick={() => { setMore(false); setAdding(true); }}><Ic name="user-plus" />{t('calls.addPeople')}</button>
            <button type="button" className={cx('call-tool', room.locked && 'is-on')} aria-pressed={room.locked} onClick={act(() => store.host('lock', { on: !room.locked }))}>
                <Ic name="lock" />{room.locked ? t('calls.meet.locked') : t('calls.meet.lock')}
            </button>
        </>
    ) : null;

    return (
        <section className="meet-full" aria-label={room.title || t('calls.meet.untitled')}>
            <header className="meet-full-head">
                <div className="meet-full-title">
                    <span className="call-live" aria-hidden="true" />
                    <div>
                        <h1>{room.title || t('calls.meet.untitled')}</h1>
                        <small className="meet-muted">{room.code} · {active.connecting ? t('calls.connecting') : elapsed} · {t('calls.meet.liveNow', { n: call.people.filter((p) => p.state === 'joined').length })}</small>
                    </div>
                </div>
                <div className="meet-row">
                    {room.locked && <span className="meet-badge"><Ic name="lock" />{t('calls.meet.locked')}</span>}
                    <button type="button" className="btn" onClick={() => copyLink(room.code)}><Ic name="link" />{t('calls.meet.copyLink')}</button>
                </div>
            </header>

            <div className={cx('meet-full-body', (call.captions || chatOpen || (room.amHost && waiting.length > 0)) && 'has-side')}>
                <div className="meet-stage">
                    {screenBy && <ScreenView id={active.screen || ''} mine={Boolean(active.sharing)} name={presenter?.name || '—'} />}
                    {active.soundBlocked && (
                        <button type="button" className="btn btn-primary meet-sound" onClick={() => void store.startSound()}><Ic name="volume" />{t('calls.turnOnSound')}</button>
                    )}
                    <ul className={cx('meet-grid', screenBy && 'is-strip')} aria-label={t('calls.meet.people')}>
                        {call.people.map((p) => (
                            <Tile key={p.id} p={p} me={p.id === me} host={hosts.has(p.id)} talking={talking.has(p.id)}
                                muted={p.id === me ? active.muted : p.state === 'joined' && mutedOthers.has(p.id)}
                                presenting={p.id === screenBy}
                                actions={room.amHost && p.id !== me && p.state === 'joined' && !hosts.has(p.id) ? (
                                    <>
                                        <button type="button" className="call-mini" onClick={act(() => store.host('mute', { account: p.id }))} title={t('calls.meet.muteThem')} aria-label={t('calls.meet.muteThem')}><Ic name="mic-off" /></button>
                                        <button type="button" className="call-mini" onClick={act(async () => { if (await confirm(t('calls.meet.removeConfirm', { name: p.name }), { danger: true, ok: t('calls.meet.remove') })) await store.host('remove', { account: p.id }); })} title={t('calls.meet.remove')} aria-label={t('calls.meet.remove')}><Ic name="x" /></button>
                                    </>
                                ) : null} />
                        ))}
                    </ul>
                </div>
                {(call.captions || chatOpen || (room.amHost && waiting.length > 0)) && (
                    <aside className="meet-side">
                        {room.amHost && waiting.length > 0 && (
                            <section className="meet-lobby" aria-label={t('calls.meet.lobby')}>
                                <h2>{t('calls.meet.asking', { n: waiting.length })}</h2>
                                <ul>
                                    {waiting.map((p) => (
                                        <li key={p.id} className="call-person">
                                            <Avatar person={p} className="call-av" />
                                            <span className="call-person-name">{p.name}</span>
                                            <button type="button" className="call-tool is-primary" onClick={act(() => store.host('admit', { account: p.id, allow: true }))}>{t('calls.meet.admit')}</button>
                                            <button type="button" className="call-tool" onClick={act(() => store.host('admit', { account: p.id, allow: false }))}>{t('calls.meet.deny')}</button>
                                        </li>
                                    ))}
                                </ul>
                                {canAlert && (
                                    <button type="button" className="call-tool" onClick={() => { askAlerts(); setCanAlert(false); }}><Ic name="bell" />{t('calls.meet.alertMe')}</button>
                                )}
                            </section>
                        )}
                        {call.captions && <Captions captions={captions} people={call.people} lang={lang} live={Boolean(call.captionsLive)} className="is-large" />}
                        {chatOpen && <MeetingChat list={chat} me={me} onClose={() => setChatOpen(false)} />}
                    </aside>
                )}
            </div>

            <footer className="meet-controls">
                <button type="button" className={cx('call-btn', active.muted && 'is-off')} onClick={act(store.toggleMute)} aria-pressed={active.muted} aria-label={active.muted ? t('calls.unmute') : t('calls.mute')} title={active.muted ? t('calls.unmute') : t('calls.mute')}><Ic name={active.muted ? 'mic-off' : 'mic'} /></button>
                <button type="button" className={cx('call-btn', active.deafened && 'is-off')} onClick={act(store.toggleDeafen)} aria-pressed={active.deafened} aria-label={active.deafened ? t('calls.undeafen') : t('calls.deafen')} title={active.deafened ? t('calls.undeafen') : t('calls.deafen')}><Ic name="headphones" /></button>
                {call.captionsAvailable && (
                    <button type="button" className={cx('call-tool', call.captions && 'is-on')} aria-pressed={call.captions} onClick={act(() => store.setCaptions(!call.captions))}>
                        <Ic name="captions" />{call.captions ? t('calls.captionsOn') : t('calls.captionsOff')}
                    </button>
                )}
                <button type="button" className={cx('call-tool', chatOpen && 'is-on')} aria-pressed={chatOpen} onClick={() => setChatOpen(!chatOpen)}
                    aria-label={unread ? `${t('calls.meet.chat')} · ${t('calls.meet.unreadN', { n: unread })}` : t('calls.meet.chat')}>
                    <Ic name="chat" />{t('calls.meet.chat')}
                    {unread > 0 && <span className="call-asking" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
                </button>
                {/* wide screens: everything in the bar; phones: the rest behind More, so the bar stays one row */}
                <span className="meet-extra">
                    {share}
                    {/* biome-ignore lint/a11y/noLabelWithoutControl: langSelect is a <select> */}
                    <label className="call-tool call-lang" title={t('calls.myLanguageHint')}>
                        <span>{t('calls.myLanguage')}</span>
                        {langSelect}
                    </label>
                    <DevicePicker compact />
                    <SpeakerCheck compact />
                    {hostTools}
                </span>
                <button type="button" className="call-tool meet-more" onClick={() => setMore(true)} aria-haspopup="dialog"><Ic name="sliders" />{t('calls.meet.more')}</button>
                <button type="button" className="call-tool is-end meet-leave" onClick={room.amHost ? () => setLeaving(true) : act(store.leave)} aria-haspopup={room.amHost ? 'dialog' : undefined}>
                    <Ic name="phone-off" />{t('calls.meet.leave')}
                </button>
            </footer>
            {more && (
                <Modal title={t('calls.meet.more')} onClose={() => setMore(false)} className="meet-more-sheet">
                    <section>
                        <h2>{t('calls.meet.myDevices')}</h2>
                        {/* biome-ignore lint/a11y/noLabelWithoutControl: langSelect is a <select> */}
                        <label className="meet-row" title={t('calls.myLanguageHint')}><span>{t('calls.myLanguage')}</span>{langSelect}</label>
                        <DevicePicker />
                        <SpeakerCheck />
                    </section>
                    {room.amHost && (
                        <section>
                            <h2>{t('calls.meet.hostTools')}</h2>
                            <div className="meet-row">{share}{hostTools}</div>
                        </section>
                    )}
                </Modal>
            )}
            {leaving && (
                <Modal title={t('calls.meet.leaveTitle')} onClose={() => setLeaving(false)}>
                    <p className="meet-muted">{t('calls.meet.leaveHelp')}</p>
                    <div className="meet-leave-choice">
                        <button type="button" className="btn btn-primary" onClick={() => { setLeaving(false); act(store.leave)(); }}>{t('calls.meet.leaveKeepGoing')}</button>
                        <button type="button" className="btn btn-danger" onClick={() => { setLeaving(false); act(() => store.host('end'))(); }}>{t('calls.meet.endForAll')}</button>
                        <button type="button" className="btn" onClick={() => setLeaving(false)}>{t('common.cancel')}</button>
                    </div>
                </Modal>
            )}
            {adding && <AddPeople call={call} me={me} onClose={() => setAdding(false)} />}
        </section>
    );
}

/** A message's web links as links (opened in a new tab), the rest as text */
export function withLinks(text: string): React.ReactNode[] {
    return text.split(/(https?:\/\/[^\s<>"'，。、）)]+)/g).map((part, i) =>
        i % 2 ? <a key={i} href={part} target="_blank" rel="noopener noreferrer">{part}</a> : part);
}

/**
 * The meeting's chat: what people in it wrote since I came in (gone when the meeting ends). Enter sends, Shift+Enter is a
 * new line; Enter that picks a word in a Chinese input method doesn't send
 */
function MeetingChat({ list, me, onClose }: { list: ChatMessage[]; me: string; onClose: () => void }) {
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLTextAreaElement>(null);
    useEffect(() => { input.current?.focus(); }, []);
    // open: everything is read, and the newest message in view
    // biome-ignore lint/correctness/useExhaustiveDependencies: a new message (the length) is the trigger
    useEffect(() => {
        calls().readChat();
        const el = box.current;
        if (el) el.scrollTop = el.scrollHeight;
    }, [list.length]);
    const send = async () => {
        const words = text.trim();
        if (!words || busy) return;
        setBusy(true);
        try {
            await calls().sendChat(words);
            setText('');
        } catch (e) {
            toast.error(t(`calls.error.${errorKey((e as Error).message)}`));
        } finally {
            setBusy(false);
            input.current?.focus();
        }
    };
    return (
        <section className="meet-chat" aria-label={t('calls.meet.chat')}>
            <header className="meet-chat-head">
                <h2>{t('calls.meet.chat')}</h2>
                <button type="button" className="call-mini" onClick={onClose} aria-label={t('common.close')} title={t('common.close')}><Ic name="x" /></button>
            </header>
            <div className="meet-chat-list" ref={box} role="log" aria-live="polite">
                {!list.length && <p className="meet-muted">{t('calls.meet.chatEmpty')}</p>}
                {list.map((m, i) => {
                    const prev = list[i - 1];
                    // the same person again within two minutes: no name and time again
                    const more = prev && prev.by.id === m.by.id && Date.parse(m.at) - Date.parse(prev.at) < 120_000;
                    return (
                        <div key={m.n} className={cx('meet-chat-msg', m.by.id === me && 'is-me', more && 'is-more')}>
                            {!more && (
                                <div className="meet-chat-who">
                                    <b>{m.by.id === me ? t('calls.you') : m.by.name}</b>
                                    <time dateTime={m.at}>{clock(Date.parse(m.at)).slice(0, 5)}</time>
                                </div>
                            )}
                            <p>{withLinks(m.text)}</p>
                        </div>
                    );
                })}
            </div>
            <form className="meet-chat-form" onSubmit={(e) => { e.preventDefault(); void send(); }}>
                <textarea ref={input} rows={2} maxLength={1000} value={text} placeholder={t('calls.meet.chatPlaceholder')} aria-label={t('calls.meet.chatPlaceholder')}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
                <button type="submit" className="call-tool is-primary" disabled={busy || !text.trim()} aria-label={t('calls.meet.send')} title={t('calls.meet.send')}><Ic name="send" /></button>
            </form>
            <small className="meet-muted">{t('calls.meet.chatNote')}</small>
        </section>
    );
}

/** Whether this browser can share a screen: desktop browsers can, phone browsers have no screen picker */
export const canShareScreen = () => typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function';

function Tile({ p, me, host, talking, muted, presenting, actions }: {
    p: CallPerson; me: boolean; host: boolean; talking: boolean; muted: boolean; presenting: boolean; actions: React.ReactNode;
}) {
    return (
        <li className={cx('meet-tile', talking && 'is-talking', p.state === 'ringing' && 'is-ringing')}>
            <Avatar person={p} className="meet-tile-av" />
            <span className="meet-tile-name">
                {p.name}
                {me && <small> · {t('calls.you')}</small>}
            </span>
            <span className="meet-tile-tags">
                {host && <span className="meet-badge">{t('calls.meet.host')}</span>}
                {presenting && <span className="meet-badge is-on"><Ic name="video" />{t('calls.meet.presenting')}</span>}
                {p.state === 'ringing' && <small>{t('calls.ringing')}</small>}
                {p.lang && p.state === 'joined' && <small>{p.lang === 'en' ? 'EN' : '中'}</small>}
                {muted && <span className="meet-muted-ic" role="img" title={t('calls.meet.micOff')} aria-label={t('calls.meet.micOff')}><Ic name="mic-off" /></span>}
            </span>
            {actions && <span className="meet-tile-actions">{actions}</span>}
        </li>
    );
}

/** The shared screen, large (my own screen too while I share it, so I see what others see) */
function ScreenView({ id, mine, name }: { id: string; mine: boolean; name: string }) {
    const video = useRef<HTMLVideoElement>(null);
    // biome-ignore lint/correctness/useExhaustiveDependencies: attaches the track again when the sharer (id, mine) changes
    useEffect(() => {
        const el = video.current;
        const track = calls().screenTrack();
        if (!el || !track) return;
        track.attach(el);
        return () => { track.detach(el); };
    }, [id, mine]);
    return (
        <figure className="meet-screen">
            <video ref={video} autoPlay playsInline muted />
            <figcaption>{mine ? t('calls.meet.youPresent') : t('calls.meet.theyPresent', { name })}</figcaption>
        </figure>
    );
}

/**
 * Microphone and speaker: the browser's devices (names show once the microphone is allowed). Kept in this browser and used
 * at once in a call. The speaker can be picked only where the browser supports it
 */
export function DevicePicker({ compact = false }: { compact?: boolean }) {
    const devices = useCalls((x) => x.devices);
    const [list, setList] = useState<MediaDeviceInfo[]>([]);
    const load = useCallback(() => {
        navigator.mediaDevices?.enumerateDevices?.().then((d) => setList(d), () => {});
    }, []);
    useEffect(() => {
        load();
        const md = navigator.mediaDevices;
        md?.addEventListener?.('devicechange', load);
        return () => md?.removeEventListener?.('devicechange', load);
    }, [load]);
    const mics = list.filter((d) => d.kind === 'audioinput' && d.deviceId);
    const speakers = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype ? list.filter((d) => d.kind === 'audiooutput' && d.deviceId) : [];
    const pick = (kind: 'mic' | 'speaker') => (e: React.ChangeEvent<HTMLSelectElement>) => { void calls().setDevice(kind, e.target.value); };
    const options = (items: MediaDeviceInfo[], n: string) => [
        <option key="" value="">{t('calls.meet.systemDefault')}</option>,
        ...items.filter((d) => d.deviceId !== 'default').map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || t(n, { n: i + 1 })}</option>)
    ];
    if (!mics.length && !speakers.length) return null;
    return (
        <div className={cx('meet-devices', compact && 'is-compact')}>
            {mics.length > 0 && (
                <label className={compact ? 'call-tool call-lang' : 'meet-row'}>
                    {compact ? <Ic name="mic" /> : <span>{t('calls.meet.microphone')}</span>}
                    <select value={devices.mic} onChange={pick('mic')} onFocus={load} aria-label={t('calls.meet.microphone')}>{options(mics, 'calls.meet.micN')}</select>
                </label>
            )}
            {speakers.length > 0 && (
                <label className={compact ? 'call-tool call-lang' : 'meet-row'}>
                    {compact ? <Ic name="volume" /> : <span>{t('calls.meet.speaker')}</span>}
                    <select value={devices.speaker} onChange={pick('speaker')} onFocus={load} aria-label={t('calls.meet.speaker')}>{options(speakers, 'calls.meet.speakerN')}</select>
                </label>
            )}
        </div>
    );
}

/**
 * A short two-note chime as a WAV file, made here (nothing to download): the speaker check plays it on the speaker picked
 */
export function chimeWav(rate = 22050): Blob {
    const notes = [[660, 0], [880, 0.28]] as const;
    const n = Math.round(rate * 1.1);
    const data = new DataView(new ArrayBuffer(44 + n * 2));
    const text = (at: number, v: string) => { for (let i = 0; i < v.length; i++) data.setUint8(at + i, v.charCodeAt(i)); };
    text(0, 'RIFF'); data.setUint32(4, 36 + n * 2, true); text(8, 'WAVE'); text(12, 'fmt ');
    data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true); data.setUint32(24, rate, true);
    data.setUint32(28, rate * 2, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true); text(36, 'data'); data.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
        const at = i / rate;
        let v = 0;
        for (const [hz, start] of notes) {
            if (at < start) continue;
            const x = at - start;
            v += Math.sin(2 * Math.PI * hz * x) * Math.exp(-x * 4) * Math.min(1, x * 200);
        }
        data.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v * 0.4)) * 0x7fff, true);
    }
    return new Blob([data.buffer], { type: 'audio/wav' });
}

/**
 * Speaker check: plays the chime on the speaker picked (or the browser's default), before joining or during a call; the others
 * in the call don't hear it
 */
export function SpeakerCheck({ compact = false }: { compact?: boolean }) {
    const speaker = useCalls((x) => x.devices.speaker);
    const [step, setStep] = useState<'' | 'playing' | 'played' | 'failed'>('');
    const playing = useRef<HTMLAudioElement | null>(null);
    useEffect(() => () => { playing.current?.pause(); }, []);
    const play = async () => {
        if (playing.current) return;
        const url = URL.createObjectURL(chimeWav());
        const el = new Audio(url);
        playing.current = el;
        const done = (ok: boolean) => { playing.current = null; URL.revokeObjectURL(url); setStep(ok ? 'played' : 'failed'); };
        el.onended = () => done(true);
        el.onerror = () => done(false);
        setStep('playing');
        try {
            const sink = el as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
            if (speaker && sink.setSinkId) { try { await sink.setSinkId(speaker); } catch { /* unplugged: the default */ } }
            await el.play();
        } catch { done(false); }
    };
    const label = step === 'playing' ? t('calls.meet.playingSound') : t('calls.meet.checkSpeaker');
    if (compact) {
        return (
            <button type="button" className={cx('call-tool', step === 'playing' && 'is-on')} onClick={() => void play()} title={t('calls.meet.speakerHint')}>
                <Ic name="volume" />{label}
            </button>
        );
    }
    return (
        <div>
            <button type="button" className="btn" onClick={() => void play()} disabled={step === 'playing'}><Ic name="volume" />{label}</button>
            {step === 'played' && <p className="meet-muted">{t('calls.meet.speakerHint')}</p>}
            {step === 'failed' && <p className="ac-state-tag is-bad">{t('calls.meet.speakerFailed')}</p>}
        </div>
    );
}
