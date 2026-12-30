import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChatPicker } from './ChatPicker';
import { call } from '../../shared/lib/bridge';
import { t } from '../../shared/i18n/i18n';
import { w } from '../../shared/i18n/words';
import { useReconnect } from '../../shared/lib/live';
import { cx, Ic } from '../../shared/ui/bits';
import { Modal, toast } from '../../shared/ui/overlay';
import {
    addFiles, cancelEdit, cancelReply, chatState, filesOf, holdVoice, loadReplies, micPress, pickAttachment, previewStudioShot, saveEdit, send, sendFiles, sendStudioShot, sendTyping, setDraft, type ShotPreview,
    stageFile, useChat, useDraft
} from './store';
import { DraftFiles, DraftShots } from './DraftParts';
import { canRecord, ReplyIcon, replyLine, useRecorder } from './extras';
import { MentionList, useMentions } from './mentions';
import { HeldBar, RecordingBar } from './VoiceBar';
import { version } from './state';
import type { Gif } from './art';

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
    const record = (e: React.MouseEvent) => {
        if (!mic.current!.isMeant(e.detail)) { text.current?.focus(); return; }
        setPicking(false);
        began.current = version(id);
        rec.start();
    };
    const replies = useChat((s) => s.replies);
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
    const text = useRef<HTMLTextAreaElement>(null);
    const at = useMentions(id, text);
    const cancelVoice = useRef<HTMLButtonElement>(null);
    const attach = useRef<HTMLButtonElement>(null);
    const typingAt = useRef(0);

    useEffect(() => loadReplies(), []);
    useReconnect(() => loadReplies());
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
    useEffect(() => {
        const go = () => { const el = text.current; if (el) { el.focus({ preventScroll: true }); el.setSelectionRange(el.value.length, el.value.length); } };
        window.addEventListener('m3d:compose', go); // a quick reply was picked
        return () => window.removeEventListener('m3d:compose', go);
    }, []);
    useEffect(() => { if (editing) text.current?.focus(); }, [editing]);
    const stopTyping = () => { if (typingAt.current) { typingAt.current = 0; sendTyping(id, false); } };
    // biome-ignore lint/correctness/useExhaustiveDependencies: stops typing once, when the composer goes
    useEffect(() => stopTyping, []);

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
        // @Name in the text: those members are told
        const mentions = at.namedIn(value);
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
            {draft.file && !editing && <DraftFiles id={id} draft={draft} onRemoved={() => attach.current?.focus()} />}
            <DraftShots id={id} draft={draft} editing={Boolean(editing)} />
            {chips && !editing && replies && replies.length > 0 && (
                <div className="ch-chips ch-replies" id={`chatReplies-${id}`} role="group" aria-label={t('chat.Composer.quickReplies')}>
                    {replies.map((r) => <button key={r} type="button" className="ch-chip" onClick={() => addReply(r)}>{r}</button>)}
                </div>
            )}
            <MentionList id={id} at={at} />
            {rec.on ? <RecordingBar rec={rec} cancel={cancelVoice} /> : held ? <HeldBar id={id} held={held} onSend={sendVoice} /> : (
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
                    role="combobox" aria-autocomplete="list" aria-haspopup="listbox" aria-expanded={at.list.length > 0}
                    aria-controls={at.list.length ? `chatAt-${id}` : undefined} aria-activedescendant={at.list.length ? `chatAt-${id}-${at.pick}` : undefined}
                    aria-label={t('chat.Composer.message', { title }).trim()} value={draft.text}
                    onChange={(e) => { type(e.target.value); at.look(e.target); }} onBlur={() => { stopTyping(); at.blur(); }}
                    onKeyDown={(e) => {
                        if (at.key(e)) return;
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
