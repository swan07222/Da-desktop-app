import { t } from '../../shared/i18n/i18n';
import { fmtBytes } from '../../shared/lib/format';
import { me, onReset, set, state, useChat } from './state';
import type { Draft, Msg, Reply, Shot } from './types';

/** What is in a conversation's box: its draft, the shots with it, and the message being answered or edited */
export const MAX_SHOTS = 5;
const draftKey = (id: string) => `m3d.chat.draft.${me}.${id}`;
export const NO_DRAFT: Draft = { text: '', file: null, shots: [] };
export function savedText(id: string) { try { return sessionStorage.getItem(draftKey(id)) || ''; } catch { return ''; } }

export function setDraft(id: string, change: Partial<Draft>) {
    const draft = { ...(state().drafts[id] || NO_DRAFT), ...change };
    set({ drafts: { ...state().drafts, [id]: draft } });
    if (state().editing?.conv === id) return; // the text of a message being edited is not a draft
    try { if (draft.text) sessionStorage.setItem(draftKey(id), draft.text); else sessionStorage.removeItem(draftKey(id)); } catch { /* kept in memory only */ }
}

export function useDraft(id: string) { return useChat((s) => s.drafts[id]) || NO_DRAFT; }

export function stageFile(id: string, file: File | null) {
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
});
