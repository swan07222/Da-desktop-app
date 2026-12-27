/** A call as the site tells it, what this window shows of it, and what the store needs from the media server's room */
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

export type Caption = { key: string; speaker: string; lang: Lang; text: string; translation: string; final: boolean; at: number };

export type Active = {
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

// What the LiveKit room needs from us (a small part of livekit-client's Room, so tests can pass a fake one)
export type RoomLike = {
    connect(url: string, token: string): Promise<void>;
    disconnect(): Promise<void> | void;
    localParticipant: {
        identity?: string;
        /** my microphone is heard now: it goes off by itself when a host mutes me or it is pulled out */
        isMicrophoneEnabled?: boolean;
        setMicrophoneEnabled(on: boolean): Promise<unknown>;
        setScreenShareEnabled?(on: boolean, options?: { audio?: boolean }): Promise<unknown>;
    };
    on(event: string, fn: (...args: never[]) => void): unknown;
    canPlaybackAudio?: boolean;
    startAudio?(): Promise<void>;
    remoteParticipants?: Map<string, { identity: string; isMicrophoneEnabled: boolean }>;
    switchActiveDevice?(kind: 'audioinput' | 'audiooutput', deviceId: string): Promise<unknown>;
};

/** A shared screen's video (livekit-client's track: attach to / detach from a <video>) */
export type ScreenTrack = { attach(el: HTMLMediaElement): HTMLMediaElement; detach(el?: HTMLMediaElement): unknown };

/** My microphone's loudness now (0 to 1; 0 while muted or with no microphone), and stop measuring */
export type MicMeter = { level(): number; stop(): void };

export type RoomMaker = () => Promise<{ room: RoomLike; events: Record<string, string>; meter?: (room: RoomLike) => MicMeter }>;
