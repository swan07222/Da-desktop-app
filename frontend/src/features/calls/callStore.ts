import { useSyncExternalStore } from 'react';
import { getJson, post, postJson } from '../../shared/lib/api';
import { path } from '../../shared/lib/path';
import { getLang } from '../../shared/i18n/i18n';
import { mergeChat, speakersWithMe, speechGate } from './callRules';
import type {
    Active, CallState, CallView, Caption, ChatMessage, Devices, EnterResult, Lang, MicMeter, RoomLike, RoomMaker, ScreenTrack
} from './callTypes';
import { liveKit } from './liveKitRoom';

type Joined = { ok: boolean; call: CallView; url: string; token: string };
// LiveKit's reasons for a disconnect that someone meant: I was taken out (4), or the meeting was ended (5)
const ON_PURPOSE = [4, 5];

const SAVED = 'm3d.call';
/** Muted in the call joined again after a reload: its microphone must not come on by itself */
const SAVED_MUTED = 'm3d.call.muted';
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

/**
 * Voice calls in this tab. The store lives in the top window (App mounts the call layer there), so a call keeps going while
 * people move between pages; the chat window in the corner is an iframe and uses the top window's store (host()).
 * The voice goes through the LiveKit media server (livekit-client, loaded only when a call starts); the site's API decides
 * who may call, ring and join (modules/chat/routes/calls.js) and tells the page about changes over the live connection.
 */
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
    /** Presses on my microphone's button that are not done yet */
    let switching = 0;
    /** Mine went off without a press (a host muted me, or it was pulled out): the button shows it, and the person is told */
    const readMine = (r: RoomLike) => {
        const on = r.localParticipant.isMicrophoneEnabled;
        if (room !== r || typeof on !== 'boolean' || switching || !state.active || state.active.connecting || state.active.muted === !on) return;
        setActive({ muted: !on });
        saveMuted(!on);
        if (!on) set({ error: 'muted' });
    };
    const applyDevices = async (r: RoomLike) => {
        for (const [kind, id] of [['audioinput', state.devices.mic], ['audiooutput', state.devices.speaker]] as const) {
            if (id && r.switchActiveDevice) { try { await r.switchActiveDevice(kind, id); } catch { /* unplugged: the default */ } }
        }
    };

    const set = (patch: Partial<CallState>) => { state = { ...state, ...patch }; watchers.forEach((f) => f()); };
    const setActive = (patch: Partial<Active>) => { if (state.active) set({ active: { ...state.active, ...patch } }); };
    const save = (id: string) => { try { if (id) sessionStorage.setItem(SAVED, id); else sessionStorage.removeItem(SAVED); } catch { /* private window */ } };
    const saveMuted = (muted: boolean) => { try { if (muted) sessionStorage.setItem(SAVED_MUTED, '1'); else sessionStorage.removeItem(SAVED_MUTED); } catch { /* private window */ } };
    const savedMuted = () => { try { return sessionStorage.getItem(SAVED_MUTED) === '1'; } catch { return false; } };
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
        } catch { if (mine > answered) set({ loaded: true }); }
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
    async function connect(j: Joined, muted = false) {
        const mine = ++attempt;
        // hung up (or another call started) while connecting: this connection must not stay open with nobody seeing it
        const stale = () => mine !== attempt || state.active?.id !== j.call.id;
        set({ active: { id: j.call.id, connecting: true, muted, deafened: false, speaking: [], joinedAt: Date.now() }, error: '', captions: [], chat: [], chatRead: 0 });
        save(j.call.id);
        saveMuted(muted);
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
            for (const e of [E.TrackMuted, E.TrackUnmuted]) {
                if (e) r.on(e, ((_pub: unknown, who: unknown) => { if (who === r.localParticipant) readMine(r); }) as never);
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
            // Mute (or deafen) pressed while connecting, or while the microphone was being turned on: the microphone ends as the
            // button shows, never on under a "muted" button
            let micOn = false;
            const matchMic = async () => {
                while (!stale() && micOn === state.active!.muted) {
                    const want = !micOn;
                    try {
                        await r.localParticipant.setMicrophoneEnabled(want);
                        micOn = want;
                    } catch (e) {
                        if (stale()) return;
                        if (micOn) throw e; // it could not be turned off: out of the call rather than heard while shown muted
                        // no microphone, or the browser said no: stay in to listen, muted, and say why
                        set({ error: 'mic' });
                        setActive({ muted: true });
                        saveMuted(true);
                    }
                }
            };
            await matchMic();
            // hung up while the microphone was being turned on: the room was closed before the mic came on, so close it again
            // (a disconnect stops the local tracks), or the mic could stay live with nobody in the call
            if (stale()) { if (room === r) room = null; try { await r.disconnect(); } catch { /* gone */ } return; }
            await applyDevices(r);
            await matchMic();
            if (stale()) { if (room === r) room = null; try { await r.disconnect(); } catch { /* gone */ } return; }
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
            readMine(r);
            void loadChat(); // a reload: what was written since I first came in
            // it may have ended (or been declined) while I was connecting, when refresh() leaves it alone: looked at once more
            void refresh();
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
        // (not waited for: the next call must not stand still while the site is slow; the media server tells the site too)
        const told = tellServer && id ? post(path`/chat/api/calls/${id}/leave`).catch(() => {}) : Promise.resolve();
        void told.then(refresh);
    }

    const callOf = (id: string) => state.calls.find((c) => c.id === id) || null;
    const update = (c: CallView) => set({ calls: [...state.calls.filter((x) => x.id !== c.id), c] });

    /** Into the call the site let me in: the one I was in is left first, so only one holds the microphone */
    async function moveTo(j: Joined, muted = false) {
        if (state.active?.id === j.call.id) { update(j.call); return; }
        if (state.active) await hangUp(true);
        update(j.call);
        await connect(j, muted);
    }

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
            // asked first: a call that is refused leaves the one I'm in alone
            const j = await post<Joined>(path`/chat/api/c/${conversationId}/call`, { lang: state.lang });
            await moveTo(j);
        },
        async join(callId: string, muted = false) {
            if (state.active?.id === callId) return;
            const j = await post<Joined>(path`/chat/api/calls/${callId}/join`, { lang: state.lang });
            await moveTo(j, muted);
        },
        async decline(callId: string) {
            set({ calls: state.calls.filter((c) => c.id !== callId) });
            try { await post(path`/chat/api/calls/${callId}/decline`); } catch { /* it rings out by itself */ }
        },
        leave: () => hangUp(true),
        /** Signed out: the next person here sees none of these calls (an answer still on its way is dropped) */
        forget() {
            answered = ++asked;
            set({ enabled: false, loaded: false, calls: [], error: '' });
        },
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
            if (!state.active) return;
            const muted = !state.active.muted;
            // still connecting: only what is wanted is noted, connect() sets the microphone to it
            if (state.active.connecting) { setActive({ muted }); saveMuted(muted); return; }
            const r = room;
            if (!r) return;
            switching += 1;
            try {
                await r.localParticipant.setMicrophoneEnabled(!muted);
                if (room !== r) return; // that call is over: another one's button is not this one's
                setActive({ muted });
                saveMuted(muted);
                if (!muted && state.error === 'mic') set({ error: '' });
            } catch { set({ error: 'mic' }); } finally { switching -= 1; readMine(r); }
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
            try { await api.join(id, savedMuted()); } catch { save(''); }
        }
    };
    return api;
}

type CallStore = ReturnType<typeof createCallStore>;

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
        try { window.m3d?.on('signed-out', store.forget); } catch { /* no bridge (tests) */ }
    }
    return local;
}

export function useCalls<T>(pick: (s: CallState) => T): T {
    const s = calls();
    return useSyncExternalStore(s.subscribe, () => pick(s.get()));
}
