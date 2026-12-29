// What a message can carry besides its words, drawn the same way on the website (areas/chat/extras.tsx) and in the phone
// app (src/chatParts.tsx): the quote of what a reply answers, "Forwarded from", reaction chips, a voice message's player;
// the voice recorder; and the dialog to forward a message.
import { useEffect, useRef, useState } from 'react';
import { t } from '../../shared/i18n/i18n';
import { cx, Ic } from '../../shared/ui/bits';
import { Dialog } from '../../shared/ui/overlay';
import { Face, Notice } from './parts';
import { forwardMsg, isListed, reactMsg, reason, REACTIONS, useChat, type Reaction, type Reply } from './store';

/** What a quote says when the message quoted has no words: its file, a photo or a voice message */
export const replyLine = (q: { text: string; file: string; voice?: boolean; image?: boolean }) =>
    q.text || (q.voice ? t('chat.Messages.voiceMessage') : q.image ? t('chat.Messages.photo') : q.file || '');
/** The icon before a quote with no words (the same as the phone app's) */
export const ReplyIcon = ({ q }: { q: { text: string; file: string; voice?: boolean; image?: boolean } }) => {
    const name = q.text ? '' : q.voice ? 'mic' : q.image ? 'image' : q.file ? 'clip' : '';
    return name ? <Ic name={name} className="ch-line-ic" /> : null;
};

/**
 * The message a reply answers, at the top of the bubble; a click shows it. gone: it was recalled since, as the list loaded here
 * says; q.gone: recalled or deleted, as the site says (with its words for it) or as heard here (without)
 */
export function ReplyQuote({ q, gone = false, onClick }: { q: Reply; gone?: boolean; onClick?: () => void }) {
    const went = q.gone ? q.text || t('chat.Messages.messageDeleted') : gone ? t('chat.Messages.messageDeleted') : '';
    return (
        <button type="button" className="ch-quote" onClick={q.gone && !gone ? undefined : onClick}>
            <b>{q.fromName}</b>
            <span>{went ? <i>{went}</i> : <><ReplyIcon q={q} />{replyLine(q)}</>}</span>
        </button>
    );
}

export const Forwarded = ({ name }: { name: string }) => <span className="ch-fwd"><Ic name="forward" className="ch-line-ic" />{t('chat.Messages.forwardedFrom', { name })}</span>;

/** Reaction chips under a bubble: a click adds or takes back one's own; the title says who */
export function Reactions({ conv, seq, list }: { conv: string; seq: number; list: Reaction[] }) {
    if (!list.length) return null;
    return (
        <div className="ch-reacts">
            {list.map((x) => (
                <button key={x.emoji} type="button" className={cx('ch-react', x.mine && 'is-mine')} aria-pressed={x.mine}
                    title={t('chat.Messages.reactedBy', { names: (x.names || []).join(', '), emoji: x.emoji })} onClick={() => void reactMsg(conv, seq, x.emoji)}>
                    {x.emoji}{x.count > 1 && <small>{x.count}</small>}
                </button>
            ))}
        </div>
    );
}

/** The reactions offered in a message's menu */
export function ReactRow({ conv, seq, mine, done }: { conv: string; seq: number; mine: string[]; done: () => void }) {
    return (
        <div className="ch-react-row" role="group" aria-label={t('chat.Messages.react')}>
            {REACTIONS.map((e) => (
                <button key={e} type="button" className={cx(mine.includes(e) && 'is-mine')} aria-label={e} onClick={() => { done(); void reactMsg(conv, seq, e); }}>{e}</button>
            ))}
        </div>
    );
}

const clockOf = (sec: number) => { const s = Math.max(0, Math.round(sec)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/**
 * A voice message: play / pause, how far, how long. The window's own address app://m3d/chat/files/… is answered by the
 * main process from the site, signed in (main/app/protocol.js), so the player loads it like any file of the window's.
 */
export function VoiceNote({ href, ms }: { href: string; ms: number }) {
    const audio = useRef<HTMLAudioElement | null>(null);
    const [playing, setPlaying] = useState(false);
    const [failed, setFailed] = useState(false);
    const [at, setAt] = useState(0);
    const [length, setLength] = useState(ms / 1000);
    useEffect(() => () => {
        audio.current?.pause();
        audio.current = null;
    }, []);
    function fail(a: HTMLAudioElement) {
        if (audio.current !== a) return;
        audio.current = null;
        setPlaying(false);
        setAt(0);
        setFailed(true);
    }
    function toggle() {
        if (audio.current && playing) { audio.current.pause(); return; }
        if (!audio.current) {
            const a = new Audio(href);
            a.ontimeupdate = () => setAt(a.currentTime);
            a.onloadedmetadata = () => { if (Number.isFinite(a.duration)) setLength(a.duration); };
            a.onplay = () => { setPlaying(true); setFailed(false); };
            a.onpause = () => setPlaying(false);
            a.onended = () => { setPlaying(false); setAt(0); };
            a.onerror = () => fail(a);
            audio.current = a;
        }
        const a = audio.current;
        setFailed(false);
        void a.play().catch((error) => {
            // Pausing while the browser is still loading also interrupts play().
            if (error?.name !== 'AbortError') fail(a);
        });
    }
    const pct = length ? Math.min(100, (at / length) * 100) : 0;
    return (
        <span className={cx('ch-voice', failed && 'is-failed')}>
            <button type="button" className="ch-voice-play" aria-label={playing ? t('chat.Messages.pause') : t('chat.Messages.play')} onClick={toggle}>
                <Ic name={playing ? 'pause' : 'play'} />
            </button>
            <span className="ch-voice-bar" aria-hidden="true"><i style={{ width: `${pct}%` }} /></span>
            <small>{clockOf(playing || at ? at : length)}</small>
            {failed && <span className="ch-voice-error" role="status">{t('chat.Messages.playFailed')}</span>}
        </span>
    );
}

/** A recording type Chromium makes and the server takes */
function recordType() {
    if (typeof MediaRecorder === 'undefined') return null;
    for (const [mime, ext] of [['audio/webm;codecs=opus', 'webm'], ['audio/webm', 'webm'], ['audio/ogg;codecs=opus', 'ogg'], ['audio/mp4', 'm4a']] as const) {
        if (MediaRecorder.isTypeSupported(mime)) return { mime, ext };
    }
    return null;
}
export const canRecord = () => Boolean(recordType() && navigator.mediaDevices?.getUserMedia);
const MAX_VOICE_MS = 5 * 60000;
/** The recorder hands over what it has this often */
const VOICE_PART_MS = 400;
/** A recording no larger than this is the file's header alone: the microphone gave no sound (blocked, or not started yet) */
const VOICE_EMPTY = 300;

/**
 * Records a voice message from the microphone and hands over the file and its length (ms): how 'send' when the person pressed
 * Send, 'hold' when it only stopped (at the time limit, or the chat was left): it is never sent by itself
 */
export function useRecorder(onDone: (file: File, ms: number, how: 'send' | 'hold') => void, onError: (text: string) => void) {
    const [on, setOn] = useState(false);
    const [ms, setMs] = useState(0);
    const rec = useRef<{ r: MediaRecorder; stream: MediaStream; keep: '' | 'send' | 'hold'; timer: ReturnType<typeof setInterval> } | null>(null);
    const done = useRef(onDone);
    done.current = onDone;
    // waiting for the microphone: a second press does not ask (and record) twice
    const asking = useRef(false);
    const here = useRef(false);
    // leaving the chat stops a recording; it waits there to be sent
    useEffect(() => {
        here.current = true;
        return () => { here.current = false; stop('hold'); };
    }, []);
    async function start() {
        const type = recordType();
        if (!type || rec.current || asking.current) return;
        let stream: MediaStream;
        asking.current = true;
        try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { if (here.current) onError(t('chat.Composer.micDenied')); return; } finally { asking.current = false; }
        // the chat was left before the answer: nothing is recorded, the microphone goes off
        if (!here.current) { for (const x of stream.getTracks()) x.stop(); return; }
        const r = new MediaRecorder(stream, { mimeType: type.mime });
        const parts: Blob[] = [];
        // the clock runs from the first sound: a microphone can take seconds to start, and what is said until then is not recorded
        let started = 0;
        let size = 0;
        const pressed = Date.now();
        r.ondataavailable = (e) => {
            if (!e.data.size) return;
            parts.push(e.data);
            size += e.data.size;
            if (!started && size > VOICE_EMPTY) started = Math.max(pressed, Date.now() - VOICE_PART_MS);
        };
        r.onstop = () => {
            const cur = rec.current;
            rec.current = null;
            for (const x of stream.getTracks()) x.stop();
            if (!cur) return;
            clearInterval(cur.timer);
            setOn(false);
            if (!cur.keep) return;
            const said = (text: string) => { if (here.current) onError(text); };
            if (!started && Date.now() - pressed >= 800) { said(t('chat.Composer.voiceEmpty')); return; }
            const length = started ? Math.min(Date.now() - started, MAX_VOICE_MS) : 0;
            if (length < 800) { said(t('chat.Composer.voiceTooShort')); return; }
            done.current(new File(parts, `voice-${Date.now()}.${type.ext}`, { type: type.mime.split(';')[0] }), length, cur.keep);
        };
        const timer = setInterval(() => {
            if (!started) return;
            const n = Date.now() - started;
            setMs(n);
            if (n >= MAX_VOICE_MS) stop('hold');
        }, 200);
        // (a microphone pulled out ends it by itself: what was said until then is kept)
        rec.current = { r, stream, keep: 'hold', timer };
        setMs(0);
        setOn(true);
        r.start(VOICE_PART_MS);
    }
    function stop(keep: '' | 'send' | 'hold') {
        const cur = rec.current;
        if (!cur || cur.r.state === 'inactive') return; // stopping already
        cur.keep = keep;
        cur.r.stop();
    }
    return { on, ms, start: () => void start(), send: () => stop('send'), cancel: () => stop('') };
}
/** A recording as long as it may be */
export const isFullVoice = (ms: number) => ms >= MAX_VOICE_MS;
export const recClock = (ms: number) => clockOf(ms / 1000);

/** Forward a message: up to 10 of one's chats (not project channels, not this one) */
export function ForwardDialog({ conv, seq, onClose }: { conv: string; seq: number; onClose: () => void }) {
    const convs = useChat((s) => s.convs).filter((c) => isListed(c) && c.id !== conv);
    const [picked, setPicked] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [q, setQ] = useState('');
    const tick = (id: string) => setPicked((x) => (x.includes(id) ? x.filter((y) => y !== id) : x.length >= 10 ? x : [...x, id]));
    const shown = convs.filter((c) => !q || c.title.toLowerCase().includes(q.trim().toLowerCase()));
    async function go(e: React.FormEvent) {
        e.preventDefault();
        if (!picked.length || busy) return;
        setBusy(true);
        setError('');
        try { await forwardMsg(conv, seq, picked); onClose(); } catch (err) { setError(reason(err)); setBusy(false); }
    }
    return (
        <Dialog className="ch-dlg" labelledBy="chatFwdTitle" onClose={onClose}>
            <form className="ch-dlg-box" onSubmit={go}>
                <header><b id="chatFwdTitle">{t('chat.Messages.forwardTo')}</b></header>
                <p className="ch-clear-hint">{t('chat.Messages.forwardPick')}</p>
                <input className="ch-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label={t('chat.Messages.forwardTo')} placeholder={t('chat.Messages.forwardTo')} />
                <Notice text={error} />
                <ul className="ch-people ch-pick">
                    {!shown.length && <li className="ch-people-none">{t('chat.Messages.noChats')}</li>}
                    {shown.map((c) => (
                        <li key={c.id}>
                            <label className="ch-person ch-pick-row">
                                <input type="checkbox" checked={picked.includes(c.id)} onChange={() => tick(c.id)} />
                                <Face id={c.id} initials={c.initials} photo={c.photo} />
                                <span className="ch-person-text"><b>{c.title}</b></span>
                            </label>
                        </li>
                    ))}
                </ul>
                <footer className="ch-pick-foot">
                    <button className="btn" type="button" onClick={onClose}>{t('common.cancel')}</button>
                    <button className="btn btn-primary" type="submit" disabled={!picked.length || busy}>{t('chat.Messages.forward')}{picked.length ? ` (${picked.length})` : ''}</button>
                </footer>
            </form>
        </Dialog>
    );
}
