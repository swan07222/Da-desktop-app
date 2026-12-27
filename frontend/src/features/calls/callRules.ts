import type { Active, CallPerson, CallView, ChatMessage } from './callTypes';

/** The calls' small rules, with no state: chat order, who speaks, the lobby, what the captions panel says */
/** Messages from others after the last one I read */
export const unreadChat = (list: readonly ChatMessage[], readN: number, me: string) => list.filter((m) => m.n > readN && m.by.id !== me).length;

/** Two lists of messages as one, each once, in order (a message can arrive both as the answer to sending it and in a fetch) */
export function mergeChat(a: readonly ChatMessage[], b: readonly ChatMessage[]): ChatMessage[] {
    const byN = new Map<number, ChatMessage>();
    for (const m of [...a, ...b]) byN.set(m.n, m);
    return [...byN.values()].sort((x, y) => x.n - y.n);
}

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

/** A person's microphone as this window knows it: on, off, or '' (they are still being called, or I am not connected yet) */
export function micOf(p: Pick<CallPerson, 'id' | 'state'>, me: string, active: Active): 'on' | 'off' | '' {
    if (p.state !== 'joined') return '';
    if (p.id === me) return active.muted ? 'off' : 'on';
    if (!active.mutedIds) return '';
    return active.mutedIds.includes(p.id) ? 'off' : 'on';
}

/** May add people to the call: anyone in a direct call; in a room's meeting, its hosts (the server refuses anyone else) */
export const canAdd = (c: CallView | null) => !c?.room || c.room.amHost;
