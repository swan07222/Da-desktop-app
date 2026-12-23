import { post } from '../../shared/lib/api';
import { call } from '../../shared/lib/bridge';
import { t } from '../../shared/i18n/i18n';
import { said, w } from '../../shared/i18n/words';
import { liveSend } from '../../shared/lib/live';
import { path } from '../../shared/lib/path';
import { loadList, poll } from './conversations';
import { cancelEdit, MAX_SHOTS, NO_DRAFT, setDraft } from './drafts';
import { errorText } from './errors';
import { generation, insertSent, onReset, set, state, version } from './state';
import { submitMessage, type SendAnswer } from './submitMessage';
import type { Msg, Pending, Reply, Shot } from './types';

let keys = 0;
const patch = (key: number, change: Partial<Pending>) => set({ pending: state().pending.map((p) => (p.key === key ? { ...p, ...change } : p)) });

// trying again: the "not sent" banner goes (it comes back if this try fails too)
export const retry = (p: Pending) => { set({ pending: state().pending.filter((x) => x.key !== p.key), notice: '' }); send(p.conv, p.text, p.file, p.shots, p.cid, p.mentions, { reply: p.reply, voice: p.voice }); };

/** Files whose sending the person stopped (by cid): the stop's own failure is not a "not sent" */
const stopped = new Set<string>();

/**
 * Stop a file while it uploads: the main process aborts it (site.cancel), the message goes, and its words go back into the box.
 * A file the site had already taken in full still arrives (it then shows as sent).
 */
export function cancelPending(p: Pending) {
    stopped.add(p.cid);
    void call('site.cancel', p.cid).catch(() => {});
    set({ pending: state().pending.filter((x) => x.key !== p.key) });
    if (p.text && !state().drafts[p.conv]?.text) setDraft(p.conv, { text: p.text, shots: p.shots });
}

export function discardPending(p: Pending) {
    const pending = state().pending.filter((x) => x.key !== p.key);
    set({ pending, ...(pending.some((x) => x.conv === p.conv && x.failed) ? {} : { notice: '' }) });
}

/** A message that did not go back into the box, to be changed: before anything typed there since */
export function editPending(p: Pending) {
    cancelEdit();
    const draft = state().drafts[p.conv] || NO_DRAFT;
    const shots = [...p.shots, ...draft.shots.filter((s) => !p.shots.some((x) => x.id === s.id))].slice(0, MAX_SHOTS);
    setDraft(p.conv, { text: [p.text, draft.text].filter(Boolean).join('\n'), file: p.file || draft.file, shots });
    if (p.reply) set({ replying: { ...state().replying, [p.conv]: p.reply } });
    discardPending(p);
}

/** randomUUID needs a secure page and a newer browser */
function newCid() {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The "connection lost" notice as last shown (a language switch since would not change what is on screen) */
let lostNotice = '';

/** extra: the message answered (reply), a voice message's length in ms (voice, with file the recording) */
export function send(id: string, text: string, file: File | null, shots: Shot[] = [], cid = newCid(), mentions: string[] = [], extra: { reply?: Reply | null; voice?: number } = {}) {
    const reply = extra.reply || null;
    const voice = extra.voice && file ? extra.voice : 0;
    const key = (keys += 1);
    const v = version(id);
    const started = generation;
    // the newest message loaded when it was sent (none loaded yet: unknown, so no older message is taken for this one)
    const loaded = state().msgs[id];
    const after = loaded ? loaded.reduce((n, m) => Math.max(n, m.seq), 0) : undefined;
    const pending: Pending = {
        after, key, conv: id, at: new Date().toISOString(), text, file, shots,
        progress: 0, failed: false, cid, mentions, reply, ...(voice ? { voice } : {})
    };
    set({ pending: [...state().pending, pending], toEnd: state().toEnd + 1 });
    const sent = (msg: Msg) => {
        const list = state().msgs[id] || [];
        // one got through: the connection is back (the very words shown then, in whatever language they were shown)
        if (lostNotice && state().notice === lostNotice) set({ notice: '' });
        set({ pending: state().pending.filter((p) => p.key !== key), msgs: { ...state().msgs, [id]: insertSent(list, msg) } });
        void loadList().catch(() => {});
    };
    const refused = (error: string) => {
        if (id === state().current) set({ notice: errorText(error) });
        set({ pending: state().pending.filter((p) => p.key !== key) });
        if ((text || shots.length) && !state().drafts[id]?.text) setDraft(id, { text, shots });
    };
    const lost = () => {
        patch(key, { failed: true });
        lostNotice = t('chat.store.connectionLostTheMessageWas');
        if (id === state().current) set({ notice: lostNotice });
    };
    const done = (status: number, d: SendAnswer | null) => {
        if (started !== generation) return;
        if (stopped.delete(cid) && !((status === 201 || status === 200) && d?.message)) return;
        if (v !== version(id)) { void poll(); return; }
        if ((status === 201 || status === 200) && d?.message) { sent(d.message); return; }
        if (status === 401) {
            if (text && !state().drafts[id]?.text) setDraft(id, { text });
            patch(key, { failed: true });
            return;
        }
        // no access any more: trying again is no use, the text goes back into the box
        if (status === 404 || status === 403) { refused(d?.error || ''); return; }
        if (status === 0) { lost(); return; }
        if (id === state().current) set({ notice: said(d) || errorText(d?.error || '') });
        patch(key, { failed: true });
    };
    const thrown = (e: unknown) => {
        if (started !== generation) return;
        const x = (e || {}) as SendAnswer;
        if (x.code === 'unknown-channel') { if (id === state().current) set({ notice: w().fileNeedsUpdate }); patch(key, { failed: true }); return; }
        done(typeof x.status === 'number' ? x.status : 0, x);
    };
    const cancelled = () => v !== version(id) || stopped.has(cid);
    void submitMessage(pending, cancelled, progress => patch(key, { progress }))
        .then(({ status, data }) => done(status, data), thrown);
}

/** The main process's own words for a failure when it has some, else the error code's, on the conversation shown */
function sayFailed(id: string, e: unknown) {
    if (id === state().current) set({ notice: said(e as Parameters<typeof said>[0]) || errorText(String((e as { message?: string })?.message || '')) });
}

/**
 * A file sent by the main process itself: picked there (chat.sendFile), or a picture of Studio's window (chat.studioShot).
 * The message joins the list when it is in; a failure says the main process's words
 */
const sendingBy = new Set<string>();

export async function sendBy(id: string, channel: 'chat.sendFile' | 'chat.studioShot', extra?: { token: string }) {
    // one picked file or screenshot at a time per conversation: a second click would send it twice
    if (sendingBy.has(id)) return;
    const started = generation;
    sendingBy.add(id);
    const cid = newCid();
    const v = version(id);
    try {
        const d = await call<{ cancelled?: boolean; message?: Msg }>(channel, id, cid, ...(extra ? [extra] : []));
        if (v !== version(id)) return;
        if (d?.message) {
            const list = state().msgs[id] || [];
            const msg = d.message;
            set({ msgs: { ...state().msgs, [id]: insertSent(list, msg) }, toEnd: state().toEnd + 1 });
            void loadList().catch(() => {});
        }
    } catch (e) {
        if (v !== version(id)) return;
        sayFailed(id, e);
    } finally {
        if (started === generation) sendingBy.delete(id);
    }
}

/** A Studio screenshot to look at before it is sent (chat.studioShot { preview }); null when it could not be taken (said) */
export type ShotPreview = { token: string; preview: string; name: string; size: number };

export async function previewStudioShot(id: string): Promise<ShotPreview | null> {
    const v = version(id);
    try {
        const d = await call<ShotPreview>('chat.studioShot', id, '', { preview: true });
        if (v !== version(id)) return null;
        return d?.token && d.preview ? d : null;
    } catch (e) {
        if (v !== version(id)) return null;
        sayFailed(id, e);
        return null;
    }
}

export const sendTyping = (id: string, on: boolean) => {
    if (!liveSend('chat.typing', { id, on })) void post(path`/chat/api/c/${id}/typing`, { on: on ? '1' : '0' }).catch(() => {});
};

onReset(() => {
    stopped.clear();
    sendingBy.clear();
    lostNotice = '';
});
