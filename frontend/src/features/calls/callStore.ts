import { useSyncExternalStore } from 'react';
import { getJson, post, postJson } from '../../shared/lib/api';
import { path } from '../../shared/lib/path';
import { getLang } from '../../shared/i18n/i18n';

/**
 * Voice calls in this tab. The store lives in the top window (App mounts the call layer there), so a call keeps going while
 * people move between pages; the chat window in the corner is an iframe and uses the top window's store (host()).
 * The voice goes through the LiveKit media server (livekit-client, loaded only when a call starts); the site's API decides
 * who may call, ring and join (modules/chat/routes/calls.js) and tells the page about changes over the live connection.
 */
export type Lang = 'zh' | 'en';
export type CallPerson = { id: string; name: string; initials: string; photo: string; state: 'ringing' | 'joined'; lang: Lang | '' };
export type LobbyPerson = { id: string; name: string; initials: string; photo: string };
/**
 * A meeting room's call (opened from a /meet link): its host, everyone with host powers (creator, co-hosts), the lobby (for
 * hosts), the lock, and who shares their screen
 */
export type CallRoom = {
    id: string; code: string; title: string; host: string; locked: boolean; amHost: boolean; waiting: LobbyPerson[];
    hosts?: string[]; presenter?: string;
};
export type CallView = {
    id: string; conversationId: string; startedBy: string; startedAt: string; answered: boolean;
    captions: boolean; captionsAvailable: boolean; me: string;
    /** the captions worker is in the call (the media server said so): captions on and this false means none will come */
    captionsLive?: boolean; people: CallPerson[]; room?: CallRoom | null;
};
/** What joining from a meeting link answered: in (the voice connects), or waiting in the lobby, or the meeting not started yet */
export type EnterResult = { state: 'joined' | 'waiting' | 'notstarted' };
/** A chat message in the call (its number n orders them; the server keeps them while the call runs) */
export type ChatMessage = { n: number; by: { id: string; name: string; initials: string; photo: string }; text: string; at: string };
/** Messages from others after the last one I read */
export const unreadChat = (list: readonly ChatMessage[], readN: number, me: string) => list.filter((m) => m.n > readN && m.by.id !== me).length;
/** Two lists of messages as one, each once, in order (a message can arrive both as the answer to sending it and in a fetch) */
export function mergeChat(a: readonly ChatMessage[], b: readonly ChatMessage[]): ChatMessage[] {
    const byN = new Map<number, ChatMessage>();
    for (const m of [...a, ...b]) byN.set(m.n, m);
    return [...byN.values()].sort((x, y) => x.n - y.n);
}
export type Caption = { key: string; speaker: string; lang: Lang; text: string; translation: string; final: boolean; at: number };
type Active = {
    id: string; connecting: boolean; muted: boolean; deafened: boolean; speaking: string[]; joinedAt: number;
    /** the browser blocked sound (joined again after a reload, with no click): a button turns it on */
    soundBlocked?: boolean;
    /** others whose microphone is off */
    mutedIds?: string[];
    /** who shares their screen now ('' nobody); sharing: it's me */
    screen?: string; sharing?: boolean;
};
/** The microphone and speaker picked (device ids; '' the browser's default) */
export type Devices = { mic: string; speaker: string };
export type CallState = {
    enabled: boolean; loaded: boolean; calls: CallView[]; active: Active | null; captions: Caption[];
    error: string; lang: Lang; devices: Devices;
    /** the call shown on its full meeting page (/meet/<code>): the corner dock hides meanwhile */
    full: string;
    /** the chat of the call I'm in, and the number of the last message I've read */
    chat: ChatMessage[]; chatRead: number;
};
type Joined = { ok: boolean; call: CallView; url: string; token: string };
// What the LiveKit room needs from us (a small part of livekit-client's Room, so tests can pass a fake one)
export type RoomLike = {
    connect(url: string, token: string): Promise<void>;
    disconnect(): Promise<void> | void;
    localParticipant: {
        identity?: string;
        setMicrophoneEnabled(on: boolean): Promise<unknown>;
        setScreenShareEnabled?(on: boolean, options?: { audio?: boolean }): Promise<unknown>;
    };
    on(event: string, fn: (...args: never[]) => void): unknown;
    canPlaybackAudio?: boolean;
    startAudio?(): Promise<void>;
    remoteParticipants?: Map<string, { identity: string; isMicrophoneEnabled: boolean }>;
    switchActiveDevice?(kind: 'audioinput' | 'audiooutput', deviceId: string): Promise<unknown>;
};
// LiveKit's reasons for a disconnect that someone meant: I was taken out (4), or the meeting was ended (5)
const ON_PURPOSE = [4, 5];
/** A shared screen's video (livekit-client's track: attach to / detach from a <video>) */
export type ScreenTrack = { attach(el: HTMLMediaElement): HTMLMediaElement; detach(el?: HTMLMediaElement): unknown };
/** My microphone's loudness now (0 to 1; 0 while muted or with no microphone), and stop measuring */
export type MicMeter = { level(): number; stop(): void };
export type RoomMaker = () => Promise<{ room: RoomLike; events: Record<string, string>; meter?: (room: RoomLike) => MicMeter }>;

/**
 * Am I speaking, from my own microphone's loudness (read every few hundredths of a second): on above ON, off once it has stayed
 * under OFF for HOLD_MS (short pauses between words keep it on). My own ring then lights in my own browser too, not only when the
 * media server's list of speakers names me
 */
export function speechGate(on = 0.18, off = 0.1, holdMs = 500) {
    let talking = false;
    let quietSince = 0;
    return (level: number, now: number): boolean => {
        if (level >= on) { talking = true; quietSince = 0; return true; }
        if (!talking) return false;
        if (level >= off) { quietSince = 0; return true; }
        if (!quietSince) quietSince = now;
        if (now - quietSince >= holdMs) talking = false;
        return talking;
    };
}
/** Who is speaking: the media server's list, and me when my own microphone says so */
export const speakersWithMe = (server: readonly string[], me: string, meTalking: boolean): string[] =>
    meTalking && me && !server.includes(me) ? [...server, me] : [...server];

const SAVED = 'm3d.call';
const MAX_CAPTIONS = 40;
const langOfSite = (): Lang => (getLang() === 'en' ? 'en' : 'zh');
const savedLang = (): Lang => { try { const v = localStorage.getItem('m3d.callLang'); return v === 'en' || v === 'zh' ? v : langOfSite(); } catch { return langOfSite(); } };
const DEVICES = 'm3d.callDevices';
const savedDevices = (): Devices => {
    try {
        const v = JSON.parse(localStorage.getItem(DEVICES) || '{}') as Partial<Devices>;
        return { mic: typeof v.mic === 'string' ? v.mic : '', speaker: typeof v.speaker === 'string' ? v.speaker : '' };
    } catch { return { mic: '', speaker: '' }; }
};
const SCREEN = 'screen_share';

/** Waiting-room alerts: the people who just asked to join (not those still waiting from before; asking again counts anew) */
export function newKnocks(before: ReadonlySet<string>, now: readonly string[]): string[] {
    return now.filter((id) => !before.has(id));
}

/**
 * A meeting's join screen while waiting (in the lobby, or for the meeting to start), told the room's news (my place in its
 * meeting, and whether it runs): join now, stop waiting (turned away, the lobby's wait ran out, the meeting ended), or keep on
 */
export function lobbyNext(step: string, me: string, live: boolean): 'enter' | 'stop' | '' {
    if (step === 'waiting') {
        // let in, or a host rang me from the lobby
        if (live && (me === 'admitted' || me === 'ringing')) return 'enter';
        return live && me === 'waiting' ? '' : 'stop';
    }
    if (step === 'notstarted' && live) return 'enter';
    return '';
}

/** How long captions may be on with no captions worker and no line before the panel says the service isn't running */
export const CAPTIONS_GRACE_MS = 15_000;
/**
 * What an empty captions panel says: '' (lines are there), waiting for someone to speak, or that no captions will come (no
 * captions worker in the call after CAPTIONS_GRACE_MS: the captions service isn't running on the server)
 */
export function captionsNote(lines: number, live: boolean, onForMs: number): '' | 'waiting' | 'noService' {
    if (lines > 0) return '';
    return !live && onForMs >= CAPTIONS_GRACE_MS ? 'noService' : 'waiting';
}

/** May add people to the call: anyone in a direct call; in a room's meeting, its hosts (the server refuses anyone else) */
export const canAdd = (c: CallView | null) => !c?.room || c.room.amHost;

export function createCallStore(makeRoom: RoomMaker) {
    let state: CallState = { enabled: false, loaded: false, calls: [], active: null, captions: [], error: '', lang: savedLang(), devices: savedDevices(), full: '', chat: [], chatRead: 0 };
    const watchers = new Set<() => void>();
    let room: RoomLike | null = null;
    // the people heard, by their track (sid, else the track itself): an element leaves with its track, not at the end of the call
    const audios = new Map<unknown, HTMLAudioElement>();
    const trackKey = (track: { sid?: string }) => track.sid || track;
    let leaving = false;
    let screenTrack: ScreenTrack | null = null;
    // speakers: the media server's list; my own voice is measured here (meter) and added to it
    let serverSpeakers: string[] = [];
    let meTalking = false;
    let meter: MicMeter | null = null;
    let meterTimer: ReturnType<typeof setInterval> | null = null;
    const showSpeakers = (me: string) => {
        const next = speakersWithMe(serverSpeakers, me, meTalking && !state.active?.muted);
        const now = state.active?.speaking || [];
        if (next.length !== now.length || next.some((x, i) => x !== now[i])) setActive({ speaking: next });
    };
    const stopMeter = () => {
        if (meterTimer) clearInterval(meterTimer);
        meterTimer = null;
        try { meter?.stop(); } catch { /* already stopped */ }
        meter = null;
        meTalking = false;
        serverSpeakers = [];
    };
    /** Who has their microphone off now (livekit-client tells each participant's state) */
    const readMuted = (r: RoomLike) => {
        if (!r.remoteParticipants) return;
        setActive({ mutedIds: [...r.remoteParticipants.values()].filter((p) => !p.isMicrophoneEnabled).map((p) => p.identity) });
    };
    const applyDevices = async (r: RoomLike) => {
        for (const [kind, id] of [['audioinput', state.devices.mic], ['audiooutput', state.devices.speaker]] as const) {
            if (id && r.switchActiveDevice) { try { await r.switchActiveDevice(kind, id); } catch { /* unplugged: the default */ } }
        }
    };

    const set = (patch: Partial<CallState>) => { state = { ...state, ...patch }; watchers.forEach((f) => f()); };
    const setActive = (patch: Partial<Active>) => { if (state.active) set({ active: { ...state.active, ...patch } }); };
    const save = (id: string) => { try { if (id) sessionStorage.setItem(SAVED, id); else sessionStorage.removeItem(SAVED); } catch { /* private window */ } };
    const saved = () => { try { return sessionStorage.getItem(SAVED) || ''; } catch { return ''; } };

    function audioBox() {
        let box = document.getElementById('m3d-call-audio');
        if (!box) { box = document.createElement('div'); box.id = 'm3d-call-audio'; box.hidden = true; document.body.appendChild(box); }
        return box;
    }
    function dropAudio() {
        audios.forEach((a) => { a.srcObject = null; a.remove(); });
        audios.clear();
    }

    /** The chat messages after the last one I have (a hint said there are new ones, or the connection came back) */
    let chatLoading: Promise<void> | null = null;
    function loadChat(): Promise<void> {
        if (chatLoading) return chatLoading.then(() => loadChat());
        const id = state.active?.id;
        if (!id || state.active?.connecting) return Promise.resolve();
        const after = state.chat.length ? state.chat[state.chat.length - 1].n : 0;
        chatLoading = getJson<{ messages: ChatMessage[] }>(path`/chat/api/calls/${id}/chat?after=${after}`)
            .then((r) => { if (state.active?.id === id) set({ chat: mergeChat(state.chat, r.messages || []) }); }, () => { /* next hint */ })
            .finally(() => { chatLoading = null; });
        return chatLoading;
    }

    // the calls list is asked again often (hints, reconnects, joins): an answer older than the last one asked, or asked before the
    // call I'm in started, must not overwrite newer news (an old list without my new call would hang it up)
    let asked = 0;
    let answered = 0;
    async function refresh() {
        const mine = ++asked;
        const callAtAsk = state.active?.id || '';
        try {
            const r = await getJson<{ enabled: boolean; calls: CallView[] }>('/chat/api/calls');
            if (mine < answered) return;
            answered = mine;
            if ((state.active?.id || '') !== callAtAsk) { void refresh(); return; }
            set({ enabled: r.enabled, loaded: true, calls: r.calls });
            if (state.active && !state.active.connecting) void loadChat();
            // the call I was in has ended (or I'm no longer in it): hang up here too
            if (state.active && !r.calls.some((c) => c.id === state.active!.id && c.me === 'joined') && !state.active.connecting) await hangUp(false);
        } catch { set({ loaded: true }); }
    }

    function onCaption(raw: Uint8Array) {
        let c: Partial<Caption> & { id?: string };
        try { c = JSON.parse(new TextDecoder().decode(raw)); } catch { return; }
        if (!c || typeof c.text !== 'string' || !c.speaker) return;
        const key = `${c.speaker}:${c.id || ''}`;
        const next: Caption = {
            key, speaker: String(c.speaker), lang: c.lang === 'en' ? 'en' : 'zh', text: c.text, translation: String(c.translation || ''),
            final: Boolean(c.final), at: Date.now()
        };
        // a partial line is replaced by its next version, and by the final one
        const rest = state.captions.filter((x) => x.key !== key);
        set({ captions: [...rest, next].slice(-MAX_CAPTIONS) });
    }

    let attempt = 0;
    async function connect(j: Joined) {
        const mine = ++attempt;
        // hung up (or another call started) while connecting: this connection must not stay open with nobody seeing it
        const stale = () => mine !== attempt || state.active?.id !== j.call.id;
        set({ active: { id: j.call.id, connecting: true, muted: false, deafened: false, speaking: [], joinedAt: Date.now() }, error: '', captions: [], chat: [], chatRead: 0 });
        save(j.call.id);
        try {
            const made = await makeRoom();
            if (stale()) return;
            const r = made.room;
            const E = made.events;
            room = r;
            r.on(E.TrackSubscribed, ((track: { kind: string; source?: string; sid?: string; attach(): HTMLMediaElement }, _pub: unknown, who: { identity: string }) => {
                // someone shares their screen: the meeting page shows it large
                if (track.kind === 'video' && track.source === SCREEN) {
                    screenTrack = track as unknown as ScreenTrack;
                    setActive({ screen: who.identity, sharing: false });
                    return;
                }
                if (track.kind !== 'audio') return;
                const el = track.attach() as HTMLAudioElement;
                el.muted = Boolean(state.active?.deafened);
                audioBox().appendChild(el);
                audios.get(trackKey(track))?.remove();
                audios.set(trackKey(track), el);
            }) as never);
            r.on(E.TrackUnsubscribed, ((track: { sid?: string; detach(): HTMLMediaElement[] }) => {
                if ((track as unknown) === screenTrack) { screenTrack = null; setActive({ screen: '' }); }
                track.detach().forEach((el) => el.remove());
                const el = audios.get(trackKey(track));
                if (el) { el.srcObject = null; el.remove(); audios.delete(trackKey(track)); }
            }) as never);
            // my own screen share: started, or stopped (also from the browser's own "stop sharing")
            if (E.LocalTrackPublished) r.on(E.LocalTrackPublished, ((pub: { source?: string; track?: ScreenTrack }) => {
                if (pub.source !== SCREEN || !pub.track) return;
                screenTrack = pub.track;
                setActive({ screen: r.localParticipant.identity || 'me', sharing: true });
            }) as never);
            if (E.LocalTrackUnpublished) r.on(E.LocalTrackUnpublished, ((pub: { source?: string }) => {
                if (pub.source !== SCREEN) return;
                screenTrack = null;
                setActive({ screen: '', sharing: false });
            }) as never);
            for (const e of [E.TrackMuted, E.TrackUnmuted, E.TrackPublished, E.TrackUnpublished, E.ParticipantConnected, E.ParticipantDisconnected]) {
                if (e) r.on(e, (() => readMuted(r)) as never);
            }
            r.on(E.ActiveSpeakersChanged, ((list: { identity: string }[]) => {
                serverSpeakers = list.map((p) => p.identity);
                showSpeakers(r.localParticipant.identity || '');
            }) as never);
            r.on(E.DataReceived, ((payload: Uint8Array, _who: unknown, _kind: unknown, topic?: string) => { if (topic === 'captions') onCaption(payload); }) as never);
            // the server ending the meeting can reach me before the answer to my own request does: that is not a lost connection
            r.on(E.Disconnected, ((reason?: number) => { if (!leaving && room === r) void hangUp(false, ON_PURPOSE.includes(reason!) ? '' : 'lost'); }) as never);
            if (E.AudioPlaybackStatusChanged) r.on(E.AudioPlaybackStatusChanged, (() => setActive({ soundBlocked: r.canPlaybackAudio === false })) as never);
            await r.connect(j.url, j.token);
            if (stale()) { if (room === r) room = null; try { await r.disconnect(); } catch { /* gone */ } return; }
            try {
                await r.localParticipant.setMicrophoneEnabled(true);
            } catch {
                // no microphone, or the browser said no: stay in to listen, muted, and say why
                set({ error: 'mic' });
                setActive({ muted: true });
            }
            // hung up while the microphone was being turned on: the room was closed before the mic came on, so close it again
            // (a disconnect stops the local tracks), or the mic could stay live with nobody in the call
            if (stale()) { if (room === r) room = null; try { await r.disconnect(); } catch { /* gone */ } return; }
            await applyDevices(r);
            if (made.meter) {
                stopMeter();
                meter = made.meter(r);
                const gate = speechGate();
                meterTimer = setInterval(() => {
                    if (room !== r || !meter) return;
                    meTalking = gate(meter.level(), Date.now());
                    showSpeakers(r.localParticipant.identity || '');
                }, 100);
            }
            readMuted(r);
            setActive({ connecting: false, soundBlocked: r.canPlaybackAudio === false });
            void loadChat(); // a reload: what was written since I first came in
        } catch {
            if (stale()) return;
            set({ error: 'connect' });
            await hangUp(true);
        }
    }

    async function hangUp(tellServer: boolean, why = '') {
        const id = state.active?.id;
        attempt += 1; // a connection still being made stops when it finishes
        leaving = true;
        try { await room?.disconnect(); } catch { /* already gone */ }
        room = null;
        leaving = false;
        screenTrack = null;
        stopMeter();
        dropAudio();
        save('');
        set({ active: null, captions: [], chat: [], chatRead: 0, ...(why ? { error: why } : {}) });
        if (tellServer && id) { try { await post(path`/chat/api/calls/${id}/leave`); } catch { /* the media server tells the site too */ } }
        void refresh();
    }

    const callOf = (id: string) => state.calls.find((c) => c.id === id) || null;
    const update = (c: CallView) => set({ calls: [...state.calls.filter((x) => x.id !== c.id), c] });

    const api = {
        get: () => state,
        subscribe(f: () => void) { watchers.add(f); return () => { watchers.delete(f); }; },
        refresh,
        callOf,
        /** The live connection's hint about a call: new chat messages in mine, or anything else (the calls again) */
        onLive(d: unknown) {
            const hint = (d || {}) as { id?: string; why?: string };
            if (hint.why === 'chat' && hint.id && hint.id === state.active?.id) return loadChat();
            return refresh();
        },
        loadChat,
        /** Write in the call's chat; the message shows at once (the others fetch it on the hint) */
        async sendChat(text: string) {
            const id = state.active?.id;
            if (!id || !text.trim()) return;
            const r = await post<{ message: ChatMessage }>(path`/chat/api/calls/${id}/chat`, { text });
            if (state.active?.id === id && r.message) set({ chat: mergeChat(state.chat, [r.message]), chatRead: Math.max(state.chatRead, r.message.n) });
        },
        /** I've seen the chat up to its last message (the panel is open) */
        readChat() {
            const last = state.chat.length ? state.chat[state.chat.length - 1].n : 0;
            if (last > state.chatRead) set({ chatRead: last });
        },
        /** Call the other person of a direct chat (or join the call already running there) */
        async start(conversationId: string) {
            if (state.active) await hangUp(true);
            const j = await post<Joined>(path`/chat/api/c/${conversationId}/call`, { lang: state.lang });
            update(j.call);
            await connect(j);
        },
        async join(callId: string) {
            if (state.active?.id === callId) return;
            if (state.active) await hangUp(true);
            const j = await post<Joined>(path`/chat/api/calls/${callId}/join`, { lang: state.lang });
            update(j.call);
            await connect(j);
        },
        async decline(callId: string) {
            set({ calls: state.calls.filter((c) => c.id !== callId) });
            try { await post(path`/chat/api/calls/${callId}/decline`); } catch { /* it rings out by itself */ }
        },
        leave: () => hangUp(true),
        async invite(ids: string[]) {
            if (!state.active || !ids.length) return;
            // JSON: a list of ids (a form would send them joined into one value)
            const r = await postJson<{ call: CallView }>(path`/chat/api/calls/${state.active.id}/invite`, { accounts: ids });
            update(r.call);
        },
        /** Join a meeting room from its link: in at once if allowed, else the lobby (the page asks again when let in) */
        async enterRoom(code: string): Promise<EnterResult> {
            const r = await post<Partial<Joined> & { state?: 'waiting' | 'notstarted' }>(path`/meet/api/r/${code}/join`, { lang: state.lang });
            if (!r.token || !r.call) return { state: r.state === 'waiting' ? 'waiting' : 'notstarted' };
            if (state.active && state.active.id !== r.call.id) await hangUp(true);
            update(r.call);
            if (state.active?.id !== r.call.id) await connect(r as Joined);
            return { state: 'joined' };
        },
        /** Stop waiting in a room's lobby */
        async cancelRoom(code: string) {
            try { await post(path`/meet/api/r/${code}/cancel`); } catch { /* the wait runs out by itself */ }
        },
        /** Host controls of a meeting room's call */
        async host(action: 'admit' | 'remove' | 'mute' | 'lock' | 'end', body: Record<string, string | boolean> = {}) {
            if (!state.active) return;
            const r = await post<{ call: CallView | null }>(path`/chat/api/calls/${state.active.id}/${action}`, body);
            if (r.call) update(r.call);
            if (action === 'end') await hangUp(false);
        },
        async setLang(lang: Lang) {
            set({ lang });
            try { localStorage.setItem('m3d.callLang', lang); } catch { /* private window */ }
            if (!state.active) return;
            const r = await post<{ call: CallView }>(path`/chat/api/calls/${state.active.id}/lang`, { lang });
            update(r.call);
        },
        async setCaptions(on: boolean) {
            if (!state.active) return;
            const r = await post<{ call: CallView }>(path`/chat/api/calls/${state.active.id}/captions`, { on });
            update(r.call);
        },
        async toggleMute() {
            if (!state.active || !room) return;
            const muted = !state.active.muted;
            try {
                await room.localParticipant.setMicrophoneEnabled(!muted);
                setActive({ muted });
                if (!muted && state.error === 'mic') set({ error: '' });
            } catch { set({ error: 'mic' }); }
        },
        /** Deafen: hear nobody, and be muted too (as people expect from voice chat) */
        async toggleDeafen() {
            if (!state.active) return;
            const deafened = !state.active.deafened;
            audios.forEach((a) => { a.muted = deafened; });
            audioBox().querySelectorAll('audio').forEach((a) => { (a as HTMLAudioElement).muted = deafened; });
            setActive({ deafened });
            if (deafened && !state.active.muted) await api.toggleMute();
        },
        clearError: () => set({ error: '' }),
        /** Share my screen (hosts of a room's meeting; one presenter at a time) or stop sharing */
        async toggleScreen() {
            if (!state.active || !room?.localParticipant.setScreenShareEnabled) return;
            const on = !state.active.sharing;
            if (on && state.active.screen) throw new Error('presenting');
            try {
                await room.localParticipant.setScreenShareEnabled(on, { audio: false });
            } catch (e) {
                // the person closed the browser's picker: nothing to say
                if ((e as Error)?.name === 'NotAllowedError' || (e as Error)?.name === 'AbortError') return;
                throw e;
            }
        },
        /** The shared screen's video now (null: nobody shares) */
        screenTrack: () => screenTrack,
        /** Pick a microphone or speaker (kept in this browser); used at once in a call */
        async setDevice(kind: 'mic' | 'speaker', id: string) {
            set({ devices: { ...state.devices, [kind]: id } });
            try { localStorage.setItem(DEVICES, JSON.stringify(state.devices)); } catch { /* private window */ }
            if (room?.switchActiveDevice) {
                try { await room.switchActiveDevice(kind === 'mic' ? 'audioinput' : 'audiooutput', id || 'default'); } catch { set({ error: 'device' }); }
            }
        },
        /** The meeting page shows this call full-size ('' none): the corner dock steps aside */
        setFull: (id: string) => { if (state.full !== id) set({ full: id }); },
        /** Turn sound on after the browser blocked it (needs this click) */
        async startSound() {
            try { await room?.startAudio?.(); setActive({ soundBlocked: false }); } catch { /* still blocked */ }
        },
        /** After a reload: back into the call this tab was in, if it is still running */
        async resume() {
            const id = saved();
            if (!id || state.active) return;
            try { await api.join(id); } catch { save(''); }
        }
    };
    return api;
}

export type CallStore = ReturnType<typeof createCallStore>;

const liveKit: RoomMaker = async () => {
    const lk = await import('livekit-client');
    const room = new lk.Room({ adaptiveStream: false, dynacast: false, audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    // my microphone's loudness, from the track the call sends (a copy of it, so stopping the measure leaves the call's alone);
    // measured again when the microphone changes (another one picked, or turned back on)
    const meter = (): MicMeter => {
        let src: MediaStreamTrack | undefined;
        let an: ReturnType<typeof lk.createAudioAnalyser> | null = null;
        const drop = () => { if (an) void an.cleanup(); an = null; };
        return {
            level() {
                const track = room.localParticipant.getTrackPublication(lk.Track.Source.Microphone)?.audioTrack;
                const now = track?.mediaStreamTrack;
                if (now !== src) {
                    drop();
                    src = now;
                    if (track && now) { try { an = lk.createAudioAnalyser(track, { cloneTrack: true }); } catch { an = null; } }
                }
                return an && track && !track.isMuted ? an.calculateVolume() : 0;
            },
            stop: drop
        };
    };
    return { room: room as unknown as RoomLike, events: lk.RoomEvent as unknown as Record<string, string>, meter };
};

let local: CallStore | null = null;
/** The window's one call store */
export function calls(): CallStore {
    if (!local) {
        local = createCallStore(liveKit);
        // the main process holds a ready update back while a call runs (it would quit the app under it)
        let inCall = false;
        const store = local;
        store.subscribe(() => {
            const now = Boolean(store.get().active);
            if (now === inCall) return;
            inCall = now;
            try { void window.m3d?.invoke('app.setInCall', now).catch(() => {}); } catch { /* no bridge (tests) */ }
        });
    }
    return local;
}

export function useCalls<T>(pick: (s: CallState) => T): T {
    const s = calls();
    return useSyncExternalStore(s.subscribe, () => pick(s.get()));
}
