import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ChatPicker } from './ChatPicker';
import { call } from '../../shared/lib/bridge';
import { t } from '../../shared/i18n/i18n';
import { w } from '../../shared/i18n/words';
import { useReconnect } from '../../shared/lib/live';
import { cx, Ic, IconButton } from '../../shared/ui/bits';
import { Modal, toast } from '../../shared/ui/overlay';
import {
    attachShot, cancelEdit, cancelReply, chatState, dropVoice, holdVoice, micPress, pickAttachment, previewStudioShot, sendStudioShot, detachShot, type ShotPreview, loadReplies, MAX_SHOTS, saveEdit, send, sendTyping,
    addFiles, filesOf, removeFile, sendFiles, setDraft, SHOT_CODE, stageFile, useChat, useDraft, wantShots
} from './store';
import { canRecord, isFullVoice, recClock, ReplyIcon, replyLine, useRecorder, VoiceNote } from './extras';
import { version } from './state';
import type { Gif } from './art';
import { useFileUrl } from './useFileUrl';

const MAX = 4000;
const WARN = 3600;
const tooLong = () => t('chat.Composer.tooLong');

export function Composer({ id, title }: { id: string; title: string }) {
    const draft = useDraft(id);
    const opened = useChat((s) => s.opened);
    const editing = useChat((s) => (s.editing?.conv === id ? s.editing : null));
    const replying = useChat((s) => s.replying[id]);
    const mic = useRef<ReturnType<typeof micPress>>(undefined);
    mic.current ??= micPress();
    // a voice message: answers the message being replied to, if any
    const sendVoice = (file: File, ms: number) => {
        const reply = chatState().replying[id];
        if (reply) cancelReply(id);
        send(id, '', file, [], undefined, [], { voice: ms, reply });
        mic.current!.sent();
    };
    // the sign-in it was recorded in: one that ends with the sign-out is nobody's
    const began = useRef(version(id));
    const rec = useRecorder((file, ms, how) => {
        if (began.current !== version(id)) return;
        if (how === 'send') sendVoice(file, ms); else holdVoice(id, file, ms);
    }, (msg) => toast.error(msg));
    // stopped and not sent yet: it stands in place of the box until it is sent or dropped
    const held = useChat((s) => s.voices[id]);
    const heldBar = useRef<HTMLDivElement>(null);
    const record = (e: React.MouseEvent) => {
        if (!mic.current!.isMeant(e.detail)) { text.current?.focus(); return; }
        setPicking(false);
        began.current = version(id);
        rec.start();
    };
    const replies = useChat((s) => s.replies);
    const codes = useChat((s) => s.codes[id]);
    const [picking, setPicking] = useState(false);
    const [chips, setChips] = useState(false); // the quick replies, behind their small button
    // a Studio screenshot shown first; sent only when the person says so
    const [look, setLook] = useState<ShotPreview | null>(null);
    const [taking, setTaking] = useState(false);
    const takeShot = async () => {
        if (taking) return;
        setTaking(true);
        try { setLook(await previewStudioShot(id)); } finally { setTaking(false); }
    };
    // @mentions: typing "@" and a few letters offers the conversation's members
    const members = useChat((s) => s.convs.find((c) => c.id === id)?.members);
    const [at, setAt] = useState<{ q: string; from: number } | null>(null);
    const [atPick, setAtPick] = useState(0);
    const atList = at ? (members || []).filter((m) => m.name.toLowerCase().includes(at.q.toLowerCase())).slice(0, 6) : [];
    const lookForAt = (el: HTMLTextAreaElement) => {
        const before = el.value.slice(0, el.selectionStart ?? el.value.length);
        const m = /(^|\s)@([^\s@]{0,20})$/.exec(before);
        setAt(m ? { q: m[2], from: before.length - m[2].length - 1 } : null);
        setAtPick(0);
    };
    const putAt = (name: string) => {
        if (!at) return;
        const el = text.current!;
        const end = el.selectionStart ?? el.value.length;
        const next = `${el.value.slice(0, at.from)}@${name} ${el.value.slice(end)}`;
        // drawn at once: the next letter goes behind the name, however soon it is typed
        flushSync(() => { setDraft(id, { text: next }); setAt(null); });
        const p = at.from + name.length + 2;
        el.focus();
        el.setSelectionRange(p, p);
    };
    const text = useRef<HTMLTextAreaElement>(null);
    const cancelVoice = useRef<HTMLButtonElement>(null);
    const attach = useRef<HTMLButtonElement>(null);
    const typingAt = useRef(0);

    useEffect(() => loadReplies(), []);
    useReconnect(() => loadReplies());
    // the @ list closes a moment after the box loses focus (a click on a name comes first)
    const blurTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
    useEffect(() => () => clearTimeout(blurTimer.current), []);
    // biome-ignore lint/correctness/useExhaustiveDependencies: resize after typing or remounting the box
    useLayoutEffect(() => {
        const el = text.current;
        if (!el) return;
        el.style.height = '38px';
        if (el.scrollHeight > 38) el.style.height = `${Math.min(el.scrollHeight + 2, 160)}px`;
    }, [draft.text, rec.on, held]);
    // opened for one of its messages (a search result): the keyboard stays where the person was looking
    const looked = useRef(chatState().focus?.conv === id ? opened : 0);
    useEffect(() => {
        if (rec.on) { looked.current = 0; cancelVoice.current?.focus({ preventScroll: true }); } else if (opened && opened !== looked.current) text.current?.focus({ preventScroll: true });
    }, [opened, rec.on]);
    // the recording bar went with the button that had the keyboard: on to its player
    const heldFile = held?.file;
    useEffect(() => { if (heldFile && document.activeElement === document.body) heldBar.current?.querySelector('button')?.focus({ preventScroll: true }); }, [heldFile]);
    useEffect(() => {
        const go = () => { const el = text.current; if (el) { el.focus({ preventScroll: true }); el.setSelectionRange(el.value.length, el.value.length); } };
        window.addEventListener('m3d:compose', go); // a quick reply was picked
        return () => window.removeEventListener('m3d:compose', go);
    }, []);
    useEffect(() => { if (editing) text.current?.focus(); }, [editing]);
    const stopTyping = () => { if (typingAt.current) { typingAt.current = 0; sendTyping(id, false); } };
    // biome-ignore lint/correctness/useExhaustiveDependencies: stops typing once, when the composer goes
    useEffect(() => stopTyping, []);

    // shot codes typed: "Attach shot T001" when this person may open it
    const typed = [...new Set((draft.text.match(SHOT_CODE) || []).map((c) => c.toUpperCase()))].slice(0, 10);
    const typedKey = typed.join(',');
    // (typedKey stands for typed in the dependencies)
    // biome-ignore lint/correctness/useExhaustiveDependencies: typedKey stands for typed, which is a new array each render
    useEffect(() => { if (typed.length && !editing) wantShots(id, [], typed); }, [typedKey, id, editing]);
    const offers = editing ? [] : typed.map((c) => codes?.[c]).filter((s) => s && !draft.shots.some((x) => x.id === s.id)).slice(0, 3);

    function type(value: string) {
        setDraft(id, { text: value });
        if (editing) return;
        if (!value.trim()) stopTyping();
        else if (Date.now() - typingAt.current > 2000) { typingAt.current = Date.now(); sendTyping(id, true); }
    }
    function insertIcon(icon: string) {
        const el = text.current;
        if (!el) return;
        const start = el.selectionStart;
        const value = el.value.slice(0, start) + icon + el.value.slice(el.selectionEnd);
        if (value.length > MAX) {
            toast.error(tooLong());
            return;
        }
        type(value);
        requestAnimationFrame(() => {
            el.focus();
            el.setSelectionRange(start + icon.length, start + icon.length);
        });
    }
    /** Sent at once, like in other chats; what is typed stays */
    async function sendGif(g: Gif, src: string) {
        setPicking(false);
        text.current?.focus({ preventScroll: true });
        const v = version(id);
        let bytes: Uint8Array<ArrayBuffer>;
        try { bytes = await call<Uint8Array<ArrayBuffer>>('chat.gif', src); } catch { if (v === version(id)) toast.error(t('chat.ChatPicker.failed')); return; }
        if (v !== version(id)) return;
        const reply = chatState().replying[id];
        if (reply) cancelReply(id);
        void send(id, '', new File([bytes], `${g.en || g.id}.gif`, { type: 'image/gif' }), [], undefined, [], { reply, gif: true });
    }
    function submit(e: React.FormEvent) {
        e.preventDefault();
        setPicking(false);
        const value = draft.text.trim();
        if (editing) { if (value) void saveEdit(value); return; }
        const files = filesOf(draft);
        if (!value && !files.length && !draft.shots.length) return;
        // words put back into the box can be longer than one message: the end would be cut off
        if (value.length > MAX) { toast.error(tooLong()); return; }
        setDraft(id, { text: '', shots: [] });
        stageFile(id, null);
        stopTyping();
        // @Name in the text: those members are told (at most 20)
        // the whole name only: "@Li" is not a mention of "Lin" (the name ends at a space, punctuation or the end)
        const named = (name: string) => new RegExp(`@${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[\\s,.!?;:，。！？；：、)）])`, 'u').test(value);
        const mentions = (members || []).filter((m) => m.name && named(m.name)).map((m) => m.id).slice(0, 20);
        if (replying) cancelReply(id);
        if (files.length > 1) void sendFiles(id, value, files, draft.shots, mentions, replying);
        else void send(id, value, draft.file, draft.shots, undefined, mentions, { reply: replying });
        mic.current!.sent();
        text.current?.focus();
    }
    function addReply(r: string) {
        const now = chatState().drafts[id]?.text || '';
        setDraft(id, { text: now.trim() ? `${now.replace(/\s+$/, '')} ${r}` : r });
        setChips(false);
        text.current?.focus();
    }
    const write = t('chat.Composer.writeAMessage');
    const left = MAX - draft.text.length;
    // nothing typed or attached: the send button records a voice message instead
    const voice = !editing && !draft.text.trim() && !draft.file && !draft.shots.length && canRecord();
    return (
        <div className={cx('ch-composer', editing && 'is-editing')}>
            {picking && !rec.on && !held && <ChatPicker onIcon={insertIcon} onGif={editing ? undefined : (g, src) => void sendGif(g, src)} onClose={() => { setPicking(false); text.current?.focus(); }} />}
            {look && (
                <Modal title={w().shotPreviewTitle} wide onClose={() => setLook(null)}>
                    <p className="ac-lead">{w().shotPreviewLead}</p>
                    <img className="ch-shot-preview" src={look.preview} alt={look.name} />
                    <div className="dk-actions">
                        <button type="button" className="btn btn-primary" onClick={() => { setLook(null); sendStudioShot(id, look); }}>
                            <Ic name="send" />{w().shotSend}
                        </button>
                        <button type="button" className="btn" disabled={taking} onClick={() => void takeShot()}>{w().shotRetake}</button>
                        <button type="button" className="btn btn-quiet" onClick={() => setLook(null)}>{w().shotCancel}</button>
                    </div>
                </Modal>
            )}
            {replying && !editing && (
                <div className="ch-replying">
                    <Ic name="reply" />
                    <span><b>{t('chat.Messages.replyingTo', { name: replying.fromName || '' })}</b><small><ReplyIcon q={replying} />{replyLine(replying)}</small></span>
                    <button type="button" className="ch-x" aria-label={t('chat.Composer.cancelReply')} title={t('chat.Composer.cancelReply')} onClick={() => { cancelReply(id); text.current?.focus(); }}><Ic name="x" /></button>
                </div>
            )}
            {editing && (
                <div className="ch-editing">
                    <Ic name="pencil" /><span>{t('chat.Composer.editingMessage')}</span>
                    <button type="button" onClick={() => { cancelEdit(); text.current?.focus(); }}>{t('chat.Composer.cancelEsc')}</button>
                </div>
            )}
            {draft.file && !editing && (
                <div className="ch-files-draft">
                    {filesOf(draft).map((file, i) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: the same file can be there twice; a row keeps nothing of its own
                        <div className="ch-file-draft ch-attach-draft" key={`${i}:${file.name}`}>
                            {file instanceof File && file.type.startsWith('image/') ? <FileThumb file={file} /> : <Ic name="clip" />}<span>{file.name}</span>
                            <IconButton label={t('chat.Composer.removeAttachment')} onClick={() => { removeFile(id, i); attach.current?.focus(); }} />
                        </div>
                    ))}
                </div>
            )}
            {(draft.shots.length > 0 || offers.length > 0) && !editing && (
                <div className="ch-shot-bar">
                    {draft.shots.map((s) => (
                        <span key={s.id} className={cx('ch-shot-chip is-attached', `is-${s.status}`)} title={`${s.projectTitle} · ${s.label}`}>
                            <i aria-hidden="true" />{s.code}
                            <button type="button" aria-label={t('chat.Composer.removeShot', { code: s.code })} onClick={() => detachShot(id, s.id)}><Ic name="x" /></button>
                        </span>
                    ))}
                    {offers.map((s) => s && (
                        <button key={s.id} type="button" className="ch-offer" disabled={draft.shots.length >= MAX_SHOTS} onClick={() => attachShot(id, s)} title={s.projectTitle}>
                            ＋ {t('chat.Composer.attachShot', { code: s.code })}
                        </button>
                    ))}
                </div>
            )}
            {chips && !editing && replies && replies.length > 0 && (
                <div className="ch-chips ch-replies" id={`chatReplies-${id}`} role="group" aria-label={t('chat.Composer.quickReplies')}>
                    {replies.map((r) => <button key={r} type="button" className="ch-chip" onClick={() => addReply(r)}>{r}</button>)}
                </div>
            )}
            {atList.length > 0 && (
                // the box keeps the focus; ↑ ↓ move the choice (aria-activedescendant), Enter or Tab takes it, a click too
                <ul className="dk-at-list" id={`chatAt-${id}`} role="listbox" aria-label={t('chat.Composer.mention')}>
                    {atList.map((m, i) => (
                        // biome-ignore lint/a11y/useKeyWithClickEvents: chosen from the message box's keys (a combobox)
                        <li key={m.id} id={`chatAt-${id}-${i}`} role="option" aria-selected={i === atPick} onMouseDown={(e) => { e.preventDefault(); putAt(m.name); }}>@{m.name}</li>
                    ))}
                </ul>
            )}
            {rec.on ? (
                <div className="ch-compose ch-recording" role="group" aria-label={t('chat.Composer.recording')}>
                    <button ref={cancelVoice} type="button" className="ch-attach" title={t('chat.Composer.cancelVoice')} aria-label={t('chat.Composer.cancelVoice')} onClick={rec.cancel}><Ic name="x" /></button>
                    <span className="ch-rec-dot" aria-hidden="true" />
                    <b className="ch-rec-time">{recClock(rec.ms)}</b>
                    <span className="ch-rec-hint">{t('chat.Composer.recording')}</span>
                    <button type="button" className="ch-send" aria-label={t('chat.Composer.sendVoice')} onClick={rec.send}>{t('chat.Composer.send')}</button>
                </div>
            ) : held ? (
                <div className="ch-compose ch-held" role="group" aria-label={t('chat.Messages.voiceMessage')} ref={heldBar}>
                    <HeldVoice key={held.file.name} file={held.file} ms={held.ms} />
                    <span className="ch-rec-hint" role="status">{isFullVoice(held.ms) ? t('chat.Composer.voiceFull') : t('chat.Composer.voiceKept')}</span>
                    <button type="button" className="btn" onClick={() => dropVoice(id)}>{t('chat.Messages.discard')}</button>
                    <button type="button" className="ch-send" aria-label={t('chat.Composer.sendVoice')} onClick={() => { dropVoice(id); sendVoice(held.file, held.ms); }}>{t('chat.Composer.send')}</button>
                </div>
            ) : (
            <form className="ch-compose" onSubmit={submit}>
                {!editing && (
                    <button ref={attach} className="ch-attach" type="button" title={t('chat.Composer.attachAFileOrImage')} onClick={() => void pickAttachment(id).then(() => text.current?.focus())}>
                        <Ic name="clip" /><span className="sr-only">{t('chat.Composer.attach')}</span>
                    </button>
                )}
                {!editing && (
                    <button className="ch-attach dk-shot-btn" type="button" title={taking ? w().shotTaking : w().studioShot} aria-busy={taking} disabled={taking} onClick={() => void takeShot()}>
                        <Ic name="cube" /><span className="sr-only">{taking ? w().shotTaking : w().studioShot}</span>
                    </button>
                )}
                {!editing && replies && replies.length > 0 && (
                    <button className={cx('ch-attach', chips && 'is-on')} type="button" title={t('chat.Composer.quickReplies')} aria-expanded={chips}
                        aria-controls={`chatReplies-${id}`} onClick={() => { setPicking(false); setChips(!chips); }}>
                        <Ic name="quick" /><span className="sr-only">{t('chat.Composer.quickReplies')}</span>
                    </button>
                )}
                <button className={cx('ch-attach', picking && 'is-on')} type="button" title={t('chat.ChatPicker.title')} aria-label={t('chat.ChatPicker.title')}
                    aria-expanded={picking} onClick={() => { setChips(false); setPicking(!picking); }}><Ic name="smile" /></button>
                <textarea ref={text} rows={1} maxLength={MAX} placeholder={write} aria-describedby="chatComposeHint"
                    role="combobox" aria-autocomplete="list" aria-haspopup="listbox" aria-expanded={atList.length > 0}
                    aria-controls={atList.length ? `chatAt-${id}` : undefined} aria-activedescendant={atList.length ? `chatAt-${id}-${atPick}` : undefined}
                    aria-label={t('chat.Composer.message', { title }).trim()} value={draft.text}
                    onChange={(e) => { type(e.target.value); lookForAt(e.target); }} onBlur={() => { stopTyping(); clearTimeout(blurTimer.current); blurTimer.current = setTimeout(() => setAt(null), 150); }}
                    onKeyDown={(e) => {
                        if (atList.length) {
                            if (e.key === 'ArrowDown') { e.preventDefault(); setAtPick((n) => Math.min(atList.length - 1, n + 1)); return; }
                            if (e.key === 'ArrowUp') { e.preventDefault(); setAtPick((n) => Math.max(0, n - 1)); return; }
                            if ((e.key === 'Enter' || e.key === 'Tab') && !e.nativeEvent.isComposing) { e.preventDefault(); putAt(atList[atPick]?.name || atList[0].name); return; }
                            if (e.key === 'Escape') { e.preventDefault(); setAt(null); return; }
                        }
                        if (e.key === 'Escape' && picking) { e.preventDefault(); setPicking(false); return; }
                        if (e.key === 'Escape' && editing) { e.preventDefault(); cancelEdit(); return; }
                        if (e.key === 'Escape' && replying) { e.preventDefault(); cancelReply(id); return; }
                        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form!.requestSubmit(); }
                    }}
                    onPaste={(e) => {
                        const files = [...e.clipboardData.files];
                        if (!files.length || editing) return;
                        e.preventDefault();
                        addFiles(id, files);
                    }} />
                {voice ? (
                    <button className="ch-send ch-mic" type="button" title={t('chat.Composer.recordVoice')} aria-label={t('chat.Composer.recordVoice')} onClick={record}><Ic name="mic" /></button>
                ) : <button className="ch-send" type="submit">{editing ? t('chat.Composer.save') : t('chat.Composer.send')}</button>}
            </form>
            )}
            {!rec.on && !held && <div className="ch-hint" id="chatComposeHint">
                <span className="ch-hint-keys">{editing ? t('chat.Composer.escToCancel') : t('chat.Composer.enterToSend')}</span>
                {draft.text.length > WARN && <span className={cx('ch-count', left < 100 && 'is-low')}>{t('chat.Composer.charsLeft', { n: left })}</span>}
            </div>}
        </div>
    );
}

/** A recording that waits, to listen to first */
function HeldVoice({ file, ms }: { file: File; ms: number }) {
    const url = useFileUrl(file);
    return url ? <VoiceNote href={url} ms={ms} /> : null;
}

/** A pasted or picked picture, shown small before it is sent */
function FileThumb({ file }: { file: File }) {
    const url = useFileUrl(file);
    return url ? <img className="ch-attach-thumb" src={url} alt="" /> : null;
}
