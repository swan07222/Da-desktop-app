import { post } from '../../shared/lib/api';
import { call } from '../../shared/lib/bridge';
import { said } from '../../shared/i18n/words';
import { liveSend } from '../../shared/lib/live';
import { path } from '../../shared/lib/path';
import { addSent, loadList, openConv, poll } from './conversations';
import { addFiles, asFiles, cancelEdit, filesOf, keepText, MAX_FILES, MAX_SHOTS, NO_DRAFT, setDraft } from './drafts';
import { tellNotSent } from './elsewhere';
import { errorText, fileGone, sendError } from './errors';
import { conv, generation, onReset, set, state, version } from './state';
import { submitMessage, type SendAnswer } from './submitMessage';
import type { Attachment, Msg, Pending, Picked, Reply, Shot, ShotPreview } from './types';
import { newKey, saveUnsent } from './unsent';

const patch = (key: number, change: Partial<Pending>) => set({ pending: state().pending.map((p) => (p.key === key ? { ...p, ...change } : p)) });
const drop = (key: number) => set({ pending: state().pending.filter((p) => p.key !== key) });

export const retry = (p: Pending) => { drop(p.key); send(p.conv, p.text, p.file, p.shots, p.cid, p.mentions, { reply: p.reply, voice: p.voice, studio: p.studio, gif: p.gif }); };

/** Files whose sending the person stopped (by cid): the stop's own failure is not a "not sent" */
const stopped = new Set<string>();

/** A message goes back into the box, before anything typed there since */
function toBox(p: Pending, file: Attachment | null) {
    cancelEdit();
    const draft = state().drafts[p.conv] || NO_DRAFT;
    const shots = [...p.shots, ...draft.shots.filter((s) => !p.shots.some((x) => x.id === s.id))].slice(0, MAX_SHOTS);
    setDraft(p.conv, { text: [p.text, draft.text].filter(Boolean).join('\n'), ...asFiles([...(file ? [file] : []), ...filesOf(draft)].slice(0, MAX_FILES)), shots });
    if (p.reply) set({ replying: { ...state().replying, [p.conv]: p.reply } });
}

/**
 * Stop a file while it uploads: the main process aborts it (site.cancel), the message goes, and its words go back into the box.
 * A file the site had already taken in full still arrives (it then shows as sent).
 */
export function cancelPending(p: Pending) {
    stopped.add(p.cid);
    void call('site.cancel', p.cid).catch(() => {});
    drop(p.key);
    if (p.text || p.shots.length) toBox(p, null);
    keepText(p.conv);
}

export function discardPending(p: Pending) {
    drop(p.key);
    keepText(p.conv);
    saveUnsent();
}

/** A message that did not go back into the box, to be changed (without a file that cannot be read any more) */
export function editPending(p: Pending) {
    toBox(p, p.noFile ? null : p.file);
    discardPending(p);
}

/** randomUUID needs a secure page and a newer browser */
function newCid() {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** turn: goes only after this one has ended (the files of one message, in order) */
type Extra = { reply?: Reply | null; voice?: number; studio?: ShotPreview; gif?: boolean; turn?: Promise<void> };
/**
 * extra: the message answered (reply), a voice message's length in ms (voice, with file the recording), a screenshot of Studio
 * the main process holds (studio), that the file is a GIF of the picker (gif). One that does not go stays in the conversation as "not sent", with why and Retry. Ends when
 * the site has answered, or it did not go
 */
export function send(id: string, text: string, file: Attachment | null, shots: Shot[] = [], cid = newCid(), mentions: string[] = [], extra: Extra = {}): Promise<void> {
    const reply = extra.reply || null;
    const voice = extra.voice && file ? extra.voice : 0;
    const key = newKey();
    // the newest message loaded when it was sent (none loaded yet: unknown, so no older message is taken for this one)
    const loaded = state().behind[id] ? undefined : state().msgs[id];
    const after = loaded ? loaded.reduce((n, m) => Math.max(n, m.seq), 0) : undefined;
    const pending: Pending = {
        after, key, conv: id, at: new Date().toISOString(), text, file, shots,
        progress: 0, failed: false, cid, mentions, reply, ...(voice ? { voice } : {}), ...(extra.studio ? { studio: extra.studio } : {}), ...(extra.gif ? { gif: true } : {})
    };
    set({ pending: [...state().pending, pending], toEnd: state().toEnd + 1 });
    // from now on it is kept, whatever happens to the app before the answer comes
    keepText(id);
    saveUnsent();
    // written under old messages (a search result): the newest are shown, with this one after them
    if (state().behind[id] && id === state().current) void openConv(id);
    return submit(pending, extra.turn);
}

/**
 * Several files at once: each a message of its own, one after another; the first answers the message replied to, the words, the
 * shots and the mentions go with the last
 */
export function sendFiles(id: string, text: string, files: Attachment[], shots: Shot[] = [], mentions: string[] = [], reply: Reply | null = null) {
    let turn: Promise<void> | undefined;
    files.forEach((file, i) => {
        const last = i === files.length - 1;
        turn = send(id, last ? text : '', file, last ? shots : [], undefined, last ? mentions : [], { reply: i ? null : reply, turn });
    });
    return turn;
}

/** The same message once more, where it stands: one the connection lost, by itself (resend.ts). quiet: not said again when it fails */
export function sendAgain(p: Pending) {
    patch(p.key, { failed: false, why: undefined, unsure: undefined, progress: 0 });
    return submit(p, undefined, true);
}

/** Give a message shown as sending to the site, and settle it by the answer */
function submit(pending: Pending, turn?: Promise<void>, quiet = false): Promise<void> {
    const { key, cid, conv: id } = pending;
    const v = version(id);
    const started = generation;
    const sent = (msg: Msg) => {
        drop(key);
        keepText(id);
        saveUnsent();
        addSent(id, msg);
        void loadList().catch(() => {});
    };
    const failed = (why: string, change: Partial<Pending> = {}) => {
        // the push brought it meanwhile: it arrived, only the answer did not
        if (!state().pending.some((p) => p.key === key)) return;
        patch(key, { failed: true, why, ...change });
        keepText(id);
        saveUnsent();
        // the person is somewhere else by now: said there, with the way back
        if (!quiet && (state().away || id !== state().current)) tellNotSent(id, conv(id)?.title || '', why);
    };
    const done = (status: number, d: SendAnswer | null) => {
        if (started !== generation) return;
        const ok = status === 201 || status === 200;
        if (stopped.delete(cid) && !(ok && d?.message)) return;
        if (v !== version(id)) { void poll(); return; }
        if (ok && d?.message) { sent(d.message); return; }
        // no answer, or one from a site in trouble: the message may be there all the same (sending it again makes no second one)
        failed(sendError(status, d), { unsure: ok || status === 0 || status === 408 || status >= 500, noFile: fileGone(d) });
    };
    const thrown = (e: unknown) => {
        const x = (e || {}) as SendAnswer;
        if (typeof x.status === 'number') done(x.status, x);
        // the window's own error: it could not read the file
        else if (e instanceof DOMException) done(404, { code: 'no-file' });
        else done(0, x);
    };
    const cancelled = () => v !== version(id) || stopped.has(cid);
    const go = () => submitMessage(pending, cancelled, progress => patch(key, { progress }));
    return (turn ? turn.then(() => { if (cancelled()) throw new DOMException('Cancelled', 'AbortError'); return go(); }) : go())
        .then(({ status, data }) => done(status, data), thrown);
}

/** The main process's own words for a failure when it has some, else the error code's, on the conversation shown */
function sayFailed(id: string, e: unknown) {
    if (id === state().current) set({ notice: said(e as Parameters<typeof said>[0]) || errorText(String((e as { message?: string })?.message || '')) });
}

/** A picture of Studio's window that was looked at first; a second press does not send it twice (each one is sent once) */
export function sendStudioShot(id: string, studio: ShotPreview) {
    if (state().pending.some((p) => p.studio?.token === studio.token)) return;
    send(id, '', null, [], undefined, [], { studio });
}

let picking = false;
/** Pick files in the main process's dialog and put them with the message being written, like dropped ones (sent with Send) */
export async function pickAttachment(id: string) {
    if (picking) return;
    picking = true;
    const v = version(id);
    try {
        const got = await call<{ files?: Picked[]; failed?: { zh: string; en: string }; cancelled?: boolean }>('chat.pickFile');
        if (!got || got.cancelled || v !== version(id)) return;
        addFiles(id, (got.files || []).map((f) => ({ path: f.path, name: f.name, size: f.size, type: f.type })));
        // one of them cannot be sent: the others are there all the same
        if (got.failed) sayFailed(id, got.failed);
    } catch (e) {
        if (v === version(id)) sayFailed(id, e);
    } finally { picking = false; }
}

/** A Studio screenshot to look at before it is sent (chat.studioShot { preview }); null when it could not be taken (said) */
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

onReset(() => stopped.clear());
