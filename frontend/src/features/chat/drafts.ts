import { t } from '../../shared/i18n/i18n';
import { call, on } from '../../shared/lib/bridge';
import { fmtBytes } from '../../shared/lib/format';
import { generation, onReset, set, state, useChat } from './state';
import type { Attachment, Draft, Msg, Reply, Shot } from './types';

/** What is in a conversation's box: its draft, the shots with it, and the message being answered or edited */
export const MAX_SHOTS = 5;
export const NO_DRAFT: Draft = { text: '', file: null, shots: [] };
/** As kept on this PC (the main process, encrypted, for this account): what comes back after the app was started again */
const kept = new Map<string, string>();
export const savedText = (id: string) => kept.get(id) ?? '';

/** Up to 1.1.11 drafts were in the session storage too, which is on disk in plain words */
const OLD = 'm3d.chat.draft.';
export function dropOldDrafts() {
    try { for (const key of Object.keys(sessionStorage)) if (key.startsWith(OLD)) sessionStorage.removeItem(key); } catch { /* storage unavailable */ }
}

/** Conversations written in since the start: a kept text that comes late must not replace what is there now */
const written = new Set<string>();

/** This account's drafts from the last run, for the boxes (one already open and still empty is filled) and the marks in the list */
export async function loadDrafts() {
    const started = generation;
    const got = await call<Record<string, string>>('chat.drafts').catch(() => null);
    if (started !== generation || !got || typeof got !== 'object') return;
    const drafts = { ...state().drafts };
    for (const [id, text] of Object.entries(got)) {
        if (written.has(id) || typeof text !== 'string' || !text) continue;
        kept.set(id, text);
        const d = drafts[id] || NO_DRAFT;
        if (!d.text && state().editing?.conv !== id) drafts[id] = { ...d, text };
    }
    set({ drafts });
}

const SAVE_MS = 600;
const unsaved = new Set<string>();
let saving: ReturnType<typeof setTimeout> | undefined;

/** What was typed last goes to the main process now (the window is hidden or closes) */
export function flushDrafts() {
    clearTimeout(saving);
    for (const id of unsaved) void call('chat.saveDraft', id, kept.get(id) || '').catch(() => { /* still in this window; the next change tries again */ });
    unsaved.clear();
}

/**
 * Keep a conversation's words for the next start: what is in the box, and the words sent with a file that is not in yet (the
 * file cannot be sent from there any more; a message of words only is kept as itself: unsent.ts). The text of a message being
 * edited is not a draft
 */
export function keepText(id: string) {
    const editing = state().editing;
    const box = editing?.conv === id ? editing.saved : state().drafts[id]?.text || '';
    const text = [...state().pending.filter((p) => p.conv === id && p.file).map((p) => p.text), box].filter(Boolean).join('\n');
    if (savedText(id) === text) return;
    written.add(id);
    kept.set(id, text);
    unsaved.add(id);
    clearTimeout(saving);
    saving = setTimeout(flushDrafts, SAVE_MS);
}

let hooked = false;
/** Saved at once when the window is hidden (an update may restart the app then), reloaded or closed */
export function hookDrafts() {
    if (hooked) return;
    hooked = true;
    document.addEventListener('visibilitychange', () => { if (document.hidden) flushDrafts(); });
    on('window-shown', (d) => { if (!d?.shown) flushDrafts(); });
    window.addEventListener('pagehide', flushDrafts);
}

export function setDraft(id: string, change: Partial<Draft>) {
    const draft = { ...(state().drafts[id] || NO_DRAFT), ...change };
    set({ drafts: { ...state().drafts, [id]: draft } });
    if (state().editing?.conv === id) return; // the text of a message being edited is not a draft
    keepText(id);
}

export function useDraft(id: string) { return useChat((s) => s.drafts[id]) || NO_DRAFT; }

export function stageFile(id: string, file: Attachment | null) {
    const max = state().maxFile;
    if (file && file.size > max) { set({ notice: t('chat.store.fileIsTooLarge', { name: file.name, size: fmtBytes(max, { trim: true }) }) }); return; }
    setDraft(id, { file });
    set({ notice: '' });
}

export function attachShot(id: string, shot: Shot) {
    const d = state().drafts[id] || NO_DRAFT;
    if (d.shots.some((s) => s.id === shot.id)) return;
    if (d.shots.length >= MAX_SHOTS) { set({ notice: t('chat.store.atMostShots', { n: MAX_SHOTS }) }); return; }
    set({ shots: { ...state().shots, [shot.id]: shot } });
    setDraft(id, { shots: [...d.shots, shot] });
}

export const detachShot = (id: string, shotId: string) => setDraft(id, { shots: (state().drafts[id] || NO_DRAFT).shots.filter((s) => s.id !== shotId) });

/** "Ask about this shot" on another page leaves the shot here for the conversation it opened */
const ATTACH = 'm3d.chat.attach'; // left by ask.ts

export function takeAttach() {
    let v: { conv?: string; shot?: Shot } | null = null;
    try { v = JSON.parse(sessionStorage.getItem(ATTACH) || 'null'); } catch { v = null; }
    if (!v?.conv || !v.shot?.id || v.conv !== state().current) return;
    try { sessionStorage.removeItem(ATTACH); } catch { /* read once anyway */ }
    if (!state().drafts[v.conv]) setDraft(v.conv, { text: savedText(v.conv) });
    attachShot(v.conv, v.shot);
}

/** The words a reply shows of a message */
export const quoteOf = (m: Msg): Reply => ({
    seq: m.seq, from: m.from, fromName: m.fromName, text: (m.text || '').slice(0, 200), file: m.file?.name || '', voice: Boolean(m.voice), image: Boolean(m.file?.image)
});

export function startReply(id: string, m: Msg) {
    cancelEdit();
    set({ replying: { ...state().replying, [id]: quoteOf(m) } });
    setTimeout(() => window.dispatchEvent(new Event('m3d:compose')));
}

export function cancelReply(id: string) {
    if (!state().replying[id]) return;
    const next = { ...state().replying };
    delete next[id];
    set({ replying: next });
}

export function startEdit(id: string, m: Msg) {
    cancelReply(id);
    const was = state().editing;
    const saved = was?.conv === id ? was.saved : (state().drafts[id]?.text || '');
    set({ editing: { conv: id, seq: m.seq, saved } });
    setDraft(id, { text: m.text });
}

export function cancelEdit() {
    const e = state().editing;
    if (!e) return;
    set({ editing: null });
    setDraft(e.conv, { text: e.saved });
}

onReset(() => {
    try { sessionStorage.removeItem(ATTACH); } catch { /* storage unavailable */ }
    dropOldDrafts();
    clearTimeout(saving);
    unsaved.clear();
    written.clear();
    kept.clear();
});
