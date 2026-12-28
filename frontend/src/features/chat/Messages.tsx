import { askTranslation, Translate } from './Translate';
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { t } from '../../shared/i18n/i18n';
import { fmtBytes } from '../../shared/lib/format';
import { useNow } from '../../shared/lib/hooks';
import { splitLinks } from '../../shared/lib/links';
import { usePicture } from '../../shared/lib/live';
import { path } from '../../shared/lib/path';
import { useMenuKeys } from '../../shared/ui/menuKeys';
import { unconfirmed } from './unsent';
import { placeMessageMenu } from './messageMenu';
import { cx, Ic, IconButton } from '../../shared/ui/bits';
import { w } from '../../shared/i18n/words';
import { confirm, Dialog, toast } from '../../shared/ui/overlay';
import { Loading } from '../../shared/ui/ScreenState';
import { systemLabel } from './ChatList';
import { clock, dayKey, dayLabel, Face } from './parts';
import { ShotCard, ShotChip } from './Shots';
import {
    cancelPending, deleteMsg, discardPending, editPending, firstUnread, focusShown, loadNewer, loadOlder, openConv, reopen, loadReplies, recallMsg, retry, sayAtEnd, setDraft, SHOT_CODE, startEdit, startReply,
    useChat, wantShots, type Msg, type Pending, type ReadMark, type Shot
} from './store';
import { ForwardDialog, Forwarded, ReactRow, Reactions, ReplyQuote, VoiceNote } from './extras';

const NONE: Msg[] = [];
const NO_CODES: Record<string, Shot | null> = {};
const near = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight < 120;
const GROUP_MS = 5 * 60000;

// ---- messages removed from my own view only (the others still see them): kept on this PC, per account and conversation
// (another person signing in on this PC sees everything); the list from before it was per account is still read
const hiddenKey = (me: string, conv: string) => `m3d.hidden.${me}.${conv}`;
const readHidden = (me: string, conv: string): number[] => {
    try {
        const v = JSON.parse(localStorage.getItem(hiddenKey(me, conv)) || localStorage.getItem(`m3d.hidden.${conv}`) || '[]');
        return Array.isArray(v) ? v.filter((x) => typeof x === 'number') : [];
    } catch { return []; }
};
const saveHidden = (me: string, conv: string, seqs: number[]) => {
    try { localStorage.setItem(hiddenKey(me, conv), JSON.stringify(seqs.slice(-2000))); localStorage.removeItem(`m3d.hidden.${conv}`); } catch { /* not kept */ }
};

// ---- replies sent by older versions of this app: a first line "「Name: the words replied to」", still drawn as a quote (a
// reply now is the site's own: msg.reply, the same on the website and in the phone app)
const QUOTE = /^「([^\n]{1,240})」\n/;
const quoteOf = (text: string) => { const m = QUOTE.exec(text); return m ? { quote: m[1], body: text.slice(m[0].length) } : { quote: '', body: text };
};

/** Addresses in a message become links (only http and https); known shot codes become chips. */
function Rich({ text, codes }: { text: string; codes: Record<string, Shot | null> }) {
    const out: ReactNode[] = [];
    splitLinks(text).forEach((part, i) => {
        if (i % 2) { out.push(<a key={`u${i}`} href={part} target="_blank" rel="noopener noreferrer">{part}</a>); return; }
        part.split(SHOT_CODE).forEach((bit, k) => {
            const s = k % 2 ? codes[bit.toUpperCase()] : null;
            out.push(s ? <ShotChip key={`s${i}.${k}`} s={s} /> : bit);
        });
    });
    return <>{out}</>;
}

/** The kind of a file, from its name: a short tag on the card */
const extOf = (name: string) => (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] || '').toUpperCase();

/** A message that did not go, and why: try again, change it, or drop it (one that always fails must not stay for ever) */
function Unsent({ p }: { p: Pending }) {
    const edit = () => { editPending(p); setTimeout(() => window.dispatchEvent(new Event('m3d:compose'))); };
    const drop = () => void confirm(t('chat.Messages.discardUnsentQ'), { ok: t('chat.Messages.discard'), danger: true }).then((yes) => { if (yes) discardPending(p); });
    return (
        <span className="ch-unsent">
            <span className="ch-why" role="alert">{t('chat.Messages.notSentWhy', { why: p.why || '' })}</span>
            <button type="button" className="ch-retry" onClick={() => retry(p)}>{t('common.tryAgain')}</button>
            {!p.voice && !p.studio && <button type="button" className="ch-retry" onClick={edit}>{t('chat.Messages.edit')}</button>}
            <button type="button" className="ch-retry" onClick={drop}>{t('chat.Messages.discard')}</button>
        </span>
    );
}

type Item = { key: string; from: string; at: Date; msg?: Msg; sending?: Pending };
/** Group: who of the other members has read one's own message (names joined, so the memoised bubble keeps still) */
type Readers = { count: number; total: number; names: string; waiting: string };

/** Group: "✓ 2 read" on one's own message; hovering the number lists who read it and who has not yet */
function ReadCount({ r }: { r: Readers }) {
    const all = r.total > 0 && r.count === r.total;
    const title = [r.count ? t('chat.Messages.readBy', { names: r.names }) : t('chat.Messages.readByNone'),
        r.waiting ? t('chat.Messages.notReadBy', { names: r.waiting }) : ''].filter(Boolean).join('\n');
    return (
        <span className={cx('ch-state ch-tick ch-readers', r.count > 0 && 'is-read')} role="img" title={title} aria-label={title}>
            <span aria-hidden="true">{all ? '✓✓' : '✓'}</span>
            {r.count > 0 && <span className="ch-readers-n">{all ? t('chat.Messages.readAll') : t('chat.Messages.readCount', { n: r.count })}</span>}
        </span>
    );
}
/** A picture in a message; one that did not come (the site is away) is named in its place, and can be asked for again */
function Photo({ href, name, onImage, onPhoto }: { href: string; name: string; onImage: () => void; onPhoto: (src: string, name: string) => void }) {
    const { gone, lost, again } = usePicture();
    if (gone) {
        return (
            <button type="button" className="ch-file is-lost" onClick={again}>
                <span className="ch-file-ext"><Ic name="refresh" /></span>
                <span className="ch-file-name"><b>{name}</b><small>{t('chat.Messages.photoNotLoaded')}</small></span>
            </button>
        );
    }
    return (
        <a className="ch-photo" href={href} data-native onClick={(e) => { e.preventDefault(); onPhoto(href, name); }}>
            {/* a small copy (the site gives the photo itself when it has none); the whole one opens on a press */}
            <img src={`${href}?thumb=1`} alt={name} loading="lazy" onLoad={onImage} onError={lost} />
        </a>
    );
}

/** The ⋯ beside a message and its menu, by keyboard too: ↑ ↓ Home End, Escape back to ⋯, Tab and a click outside close it */
function Actions({ seq, menu, onMenu, children }: { seq: number; menu: boolean; onMenu: (seq: number) => void; children: ReactNode }) {
    const actions = useRef<HTMLDivElement>(null);
    useMenuKeys(menu, () => onMenu(0), actions);
    return (
        <div className="ch-actions" ref={actions}>
            <button type="button" className="ch-act-btn" aria-haspopup="menu" aria-label={t('chat.Messages.messageActions')} title={t('chat.Messages.messageActions')} aria-expanded={menu} onClick={() => onMenu(menu ? 0 : seq)}>⋯</button>
            {menu && <div className="row-menu-list ch-act-menu" role="menu" ref={placeMessageMenu}>{children}</div>}
        </div>
    );
}

/** Off everybody's screen, however old it is; the site says who may (msg.mayDelete) */
function DeleteForAll({ conv, seq, onMenu }: { conv: string; seq: number; onMenu: (seq: number) => void }) {
    return (
        <button type="button" role="menuitem" className="is-danger" onClick={() => {
            onMenu(0);
            void confirm(t('chat.Messages.deleteForAllQ'), { ok: t('chat.Messages.deleteForAll'), danger: true }).then((yes) => { if (yes) void deleteMsg(conv, seq); });
        }}><Ic name="trash" />{t('chat.Messages.deleteForAll')}</button>
    );
}

type BubbleProps = {
    conv: string; item: Item; mine: boolean; read: boolean; readers?: Readers; codes: Record<string, Shot | null>; shots: Record<string, Shot | null>;
    canChange: boolean; menu: boolean; hit: boolean;
    /** the message this one answers was recalled */
    answersGone: boolean;
    onMenu: (seq: number) => void; onImage: () => void; onPhoto: (src: string, name: string) => void;
    onHide: (seq: number) => void; onJump: (seq: number) => void; onForward: (seq: number) => void;
};

const Bubble = memo(function Bubble({ conv, item, mine, read, readers, codes, shots, canChange, menu, hit, answersGone, onMenu, onImage, onPhoto, onHide, onJump, onForward }: BubbleProps) {
    const { msg, sending } = item;
    const up = sending?.file || sending?.studio; // a file on its way
    const sendingText = sending && !sending.failed && !up;
    const { quote, body } = quoteOf(msg ? msg.text : sending!.text);
    const text = msg ? msg.text : sending!.text;
    const file = msg?.file;
    const href = msg ? path`/chat/files/${conv}/${msg.seq}` : '';
    const cards = msg ? (msg.shots || []).map((id) => shots[id]).filter((s): s is Shot => Boolean(s)) : sending!.shots;
    const press = useRef<ReturnType<typeof setTimeout>>(undefined);
    useEffect(() => () => clearTimeout(press.current), []);
    const expired = Boolean(file && (file.expired || msg?.fileExpired));
    const photo = Boolean(file?.image && !expired && !text && !cards.length && !msg?.reply && !msg?.forwarded);
    const voice = Boolean(msg?.voice && file && !expired && !file.image);
    const longPress = msg ? {
        onTouchStart: () => { press.current = setTimeout(() => onMenu(msg!.seq), 500); },
        onTouchEnd: () => clearTimeout(press.current),
        onTouchMove: () => clearTimeout(press.current)
    } : {};
    if (msg?.recalled) {
        return (
            <div className={cx('ch-row', mine && 'is-mine', menu && 'has-menu')} data-seq={msg.seq} {...(msg.mayDelete ? longPress : {})}
                onContextMenu={msg.mayDelete ? (e) => { e.preventDefault(); onMenu(msg.seq); } : undefined}>
                <div className="ch-bubble is-recalled">
                    <span className="ch-recalled">{mine ? t('chat.Messages.youRecalled') : t('chat.Messages.messageRecalled')}</span>
                    {msg.original && (msg.original.text || msg.original.file) && (
                        <span className="ch-original" title={t('chat.Messages.onlyAdminsSeeThis')}>{t('chat.Messages.originally')}: {msg.original.text || msg.original.file?.name}</span>
                    )}
                </div>
                {msg.mayDelete && <Actions seq={msg.seq} menu={menu} onMenu={onMenu}><DeleteForAll conv={conv} seq={msg.seq} onMenu={onMenu} /></Actions>}
            </div>
        );
    }
    return (
        <div className={cx('ch-row', mine && 'is-mine', hit && 'is-hit', menu && 'has-menu')} data-seq={msg?.seq} {...longPress}
            onContextMenu={msg ? (e) => { e.preventDefault(); onMenu(msg.seq); } : undefined}>
            <div className={cx('ch-bubble', photo && 'is-photo')} title={clock(item.at)}>
                {msg?.forwarded && <Forwarded name={msg.forwarded.fromName || ''} />}
                {(msg?.reply || sending?.reply) && <ReplyQuote q={(msg?.reply || sending?.reply)!} gone={answersGone} onClick={msg?.reply ? () => onJump(msg.reply!.seq) : undefined} />}
                {sending?.studio && <span className="ch-photo is-up"><img src={sending.studio.preview} alt={w().shotPreviewTitle} onLoad={onImage} /></span>}
                {sending && up && (
                    <span className="ch-file is-up">
                        <span className="ch-file-ext">{sending.voice ? <Ic name="mic" /> : extOf(up.name) || <Ic name="clip" />}</span>
                        <span className="ch-file-name">
                            <b>{sending.voice ? t('chat.Messages.voiceMessage') : sending.studio ? w().shotPreviewTitle : up.name}</b>
                            {!sending.failed && <small role="status">{sending.progress ? `${sending.progress}%` : t('chat.Messages.sending')}</small>}
                        </span>
                        {!sending.failed && <button type="button" className="ch-file-stop" title={t('chat.Messages.stopSending')} aria-label={t('chat.Messages.stopSending')} onClick={() => cancelPending(sending)}><Ic name="x" /></button>}
                    </span>
                )}
                {voice && msg?.voice && <VoiceNote href={href} ms={msg.voice.ms} />}
                {file && expired && (
                    <span className="ch-file is-gone"><span className="ch-file-ext"><Ic name="clock" /></span><span className="ch-file-name"><b>{file.name}</b><small>{t('chat.Messages.fileExpired')}</small></span></span>
                )}
                {file && !expired && file.image && <Photo href={href} name={file.name} onImage={onImage} onPhoto={onPhoto} />}
                {file && !expired && !file.image && !voice && (
                    <a className="ch-file" href={`${href}?download=1`} data-native download={file.name} title={t('chat.Messages.download')}>
                        <span className="ch-file-ext">{extOf(file.name) || <Ic name="clip" />}</span>
                        <span className="ch-file-name"><b>{file.name}</b><small>{fmtBytes(file.size)}</small></span>
                        <Ic name="download" className="ch-file-dl" />
                    </a>
                )}
                {msg?.unreadable && <span className="ch-recalled">{t('chat.Messages.unreadable')}</span>}
                {quote && <div className="ch-quote">{quote}</div>}
                {body && <div className="ch-text"><Rich text={body} codes={codes} /></div>}
                {body && msg && <Translate conv={conv} seq={msg.seq} text={body} own={mine} />}
                {cards.length > 0 && <div className="ch-shots">{cards.map((s) => <ShotCard key={s.id} s={s} />)}</div>}
                {(msg?.editedAt || (mine && (msg || sendingText))) && (
                    <span className="ch-meta">
                        {msg?.editedAt && <span className="ch-edited">{t('chat.Messages.edited')}</span>}
                        {mine && sendingText && <span className="ch-state">{t('chat.Messages.sending')}</span>}
                        {mine && msg && readers && <ReadCount r={readers} />}
                        {mine && msg && !readers && (
                            <span className={cx('ch-state ch-tick', read && 'is-read')} role="img" title={read ? t('chat.Messages.read') : t('chat.Messages.sent')} aria-label={read ? t('chat.Messages.read') : t('chat.Messages.sent')}>
                                <span aria-hidden="true">{read ? '✓✓' : '✓'}</span>
                                {read && t('chat.Messages.read')}
                            </span>
                        )}
                    </span>
                )}
                {sending?.failed && <Unsent p={sending} />}
                {msg?.reactions && msg.reactions.length > 0 && <Reactions conv={conv} seq={msg.seq} list={msg.reactions} />}
            </div>
            {msg && (
                <Actions seq={msg.seq} menu={menu} onMenu={onMenu}>
                    {menu && (
                        <>
                            <ReactRow conv={conv} seq={msg.seq} mine={(msg.reactions || []).filter((x) => x.mine).map((x) => x.emoji)} done={() => onMenu(0)} />
                            <button type="button" role="menuitem" onClick={() => { onMenu(0); startReply(conv, msg); }}><Ic name="reply" />{t('chat.Messages.reply')}</button>
                            {msg.text && <button type="button" role="menuitem" onClick={() => {
                                onMenu(0);
                                void navigator.clipboard.writeText(quoteOf(msg.text).body).then(() => toast(t('chat.Messages.copied')), () => toast.error(t('common.thatDidNotWorkPlease')));
                            }}><Ic name="copy" />{t('chat.Messages.copy')}</button>}
                            {mine && body && <button type="button" role="menuitem" onClick={() => { onMenu(0); askTranslation(conv, msg.seq); }}><Ic name="translate" />{w().translate}</button>}
                            {!expired && <button type="button" role="menuitem" onClick={() => { onMenu(0); onForward(msg.seq); }}><Ic name="forward" />{t('chat.Messages.forward')}</button>}
                            {canChange && msg.text && !file && <button type="button" role="menuitem" onClick={() => { onMenu(0); startEdit(conv, msg); }}><Ic name="pencil" />{t('chat.Messages.edit')}</button>}
                            {canChange && <button type="button" role="menuitem" className="is-danger" title={t('chat.Messages.recallHint')} onClick={() => {
                                onMenu(0);
                                void confirm(t('chat.Messages.recallQ'), { ok: t('chat.Messages.recall'), danger: true }).then((yes) => { if (yes) void recallMsg(conv, msg.seq); });
                            }}><Ic name="undo" />{t('chat.Messages.recall')}</button>}
                            {msg.mayDelete && <DeleteForAll conv={conv} seq={msg.seq} onMenu={onMenu} />}
                            <button type="button" role="menuitem" className="is-danger" onClick={() => {
                                onMenu(0);
                                void confirm(t('chat.Messages.deleteForMeQ'), { ok: t('chat.Messages.deleteForMe'), danger: true }).then((yes) => { if (yes) onHide(msg.seq); });
                            }}><Ic name="eye-off" />{t('chat.Messages.deleteForMe')}</button>
                        </>
                    )}
                </Actions>
            )}
        </div>
    );
});

/** A notice from the server (delivery, client sign-off or change request): a card in the middle */
function SystemCard({ m, conv, menu, onMenu }: { m: Msg; conv: string; menu: boolean; onMenu: (seq: number) => void }) {
    const s = m.system;
    return (
        <div className={cx('ch-system', menu && 'has-menu')} data-seq={m.seq} onContextMenu={m.mayDelete ? (e) => { e.preventDefault(); onMenu(m.seq); } : undefined}>
            <b>{systemLabel(s?.kind || '')}</b>
            <p>{m.text}</p>
            {s?.note && <p className="ch-system-note">{s.note}</p>}
            <span className="ch-system-foot">
                <time>{clock(new Date(m.at))}</time>
                {s?.url && <a href={s.url}>{t('chat.Messages.openProject')} ↗</a>}
            </span>
            {m.mayDelete && <Actions seq={m.seq} menu={menu} onMenu={onMenu}><DeleteForAll conv={conv} seq={m.seq} onMenu={onMenu} /></Actions>}
        </div>
    );
}

/** No messages yet: a word to start with */
function Hello({ id, title }: { id: string; title: string }) {
    const replies = useChat((s) => s.replies);
    useEffect(() => loadReplies(), []);
    const pick = (text: string) => { setDraft(id, { text }); window.dispatchEvent(new Event('m3d:compose')); };
    return (
        <div className="ch-hello">
            <span className="ch-blank-ic" aria-hidden="true"><Ic name="chat" /></span>
            <b>{t('chat.Messages.sayHello', { name: title })}</b>
            <p>{t('chat.Messages.helloHint')}</p>
            {replies && replies.length > 0 && (
                <div className="ch-chips">{replies.slice(0, 3).map((r) => <button key={r} type="button" className="ch-chip" onClick={() => pick(r)}>{r}</button>)}</div>
            )}
        </div>
    );
}

export function Messages({ id, me, title }: { id: string; me: string; title: string }) {
    const all = useChat((s) => s.msgs[id]) || NONE;
    // a deleted message leaves nothing to see
    const list = useMemo(() => (all.some((m) => m.deleted) ? all.filter((m) => !m.deleted) : all), [all]);
    const loaded = useChat((s) => Boolean(s.msgs[id]));
    const pending = useChat((s) => s.pending);
    const more = useChat((s) => Boolean(s.more[id]));
    const behind = useChat((s) => Boolean(s.behind[id]));
    const cached = useChat((s) => Boolean(s.cached[id]));
    const unread = useChat((s) => s.convs.find((c) => c.id === id)?.unread || 0);
    const endShown = useChat((s) => s.atEnd);
    const failed = useChat((s) => s.failed[id]);
    const toEnd = useChat((s) => s.toEnd);
    const focus = useChat((s) => s.focus);
    const shots = useChat((s) => s.shots);
    const codes = useChat((s) => s.codes[id]) || NO_CODES;
    const peerRead = useChat((s) => s.convs.find((c) => c.id === id)?.peerRead || 0);
    const readBy = useChat((s) => s.convs.find((c) => c.id === id)?.readBy);
    const members = useChat((s) => s.convs.find((c) => c.id === id)?.members);
    // a poll brings new objects even when nothing changed: compare what they say, so the bubbles keep still
    const readKey = readBy ? JSON.stringify([readBy, (members || []).map((x) => [x.id, x.name])]) : '';
    const readersOf = useMemo(() => {
        if (!readKey) return null;
        const [readBy, people] = JSON.parse(readKey) as [ReadMark[], [string, string][]];
        const nameOf = new Map(people);
        const cache = new Map<number, Readers>();
        return (seq: number): Readers => {
            const hit = cache.get(seq);
            if (hit) return hit;
            const done = readBy.filter((r) => r.from < seq && r.read >= seq);
            const rest = readBy.filter((r) => r.from < seq && r.read < seq);
            const names = (list: typeof readBy) => list.map((r) => nameOf.get(r.id) || '?').join(', ');
            const r = { count: done.length, total: done.length + rest.length, names: names(done), waiting: names(rest) };
            cache.set(seq, r);
            return r;
        };
    }, [readKey]);
    const box = useRef<HTMLDivElement>(null);
    const atEnd = useRef(true);
    // where the reader is: kept for what comes next, and told to the chat page (a message is read when the end is on the screen)
    const look = (el: HTMLElement) => { atEnd.current = near(el); sayAtEnd(atEnd.current && loaded && !behind); };
    const shown = useRef({ first: 0, toEnd: -1, behind: false });
    const [menu, setMenu] = useState(0);
    const [hit, setHit] = useState(0);
    const [photo, setPhoto] = useState<{ src: string; name: string } | null>(null);
    const now = useNow(15000);
    const [hidden, setHidden] = useState<number[]>(() => readHidden(me, id));
    const hiddenSet = useMemo(() => new Set(hidden), [hidden]);
    useEffect(() => { setHidden(readHidden(me, id)); }, [me, id]);
    // the conversation open now (onHide stays the same function for the bubbles, but saves to this one, not the first)
    const where = useRef({ me, id });
    where.current = { me, id };
    const onHide = useRef((seq: number) => setHidden((h) => { const next = [...h, seq]; saveHidden(where.current.me, where.current.id, next); return next; })).current;
    const [forward, setForward] = useState(0);
    const onForward = useRef((seq: number) => setForward(seq)).current;
    const rowOf = (seq: number) => box.current?.querySelector<HTMLElement>(`[data-seq="${seq}"]`);
    // shown in the middle and marked for a moment; it stays there while the pictures above it load, unless the reader moves on
    const held = useRef(0);
    const show = (seq: number, behavior: ScrollBehavior = 'auto') => {
        rowOf(seq)?.scrollIntoView({ block: 'center', behavior });
        held.current = seq;
        setHit(seq);
        setTimeout(() => { setHit((h) => (h === seq ? 0 : h)); if (held.current === seq) held.current = 0; }, 2400);
    };
    // a reply's quote: the message it answers. One that is not loaded is loaded first (the layout effect below shows it)
    const onJump = useRef((seq: number) => { if (rowOf(seq)) show(seq, 'smooth'); else void openConv(where.current.id, seq); }).current;
    // new ones came while the reader was further up: to the first of them, and when that one is on the screen, to the end
    const toNew = () => {
        const seq = firstUnread(id);
        const row = seq ? rowOf(seq)?.getBoundingClientRect() : undefined;
        const view = box.current?.getBoundingClientRect();
        box.current?.focus({ preventScroll: true }); // the button goes; the arrow keys then move the messages
        void openConv(id, row && view && row.bottom > view.top && row.top < view.bottom ? 0 : seq);
    };

    // one Item per message (and per message being sent), kept while the message object is the same: the bubbles (memo) see the
    // same item and do not draw again when something else in the list changes
    const made = useRef(new WeakMap<Msg | Pending, Item>());
    const itemOf = (x: Msg | Pending, make: () => Item) => { let it = made.current.get(x); if (!it) { it = make(); made.current.set(x, it); } return it; };
    // biome-ignore lint/correctness/useExhaustiveDependencies: itemOf reads only the ref
    const items = useMemo<Item[]>(() => [
        ...list.filter((m) => !hiddenSet.has(m.seq)).map((m) => itemOf(m, () => ({ key: `m${m.seq}`, from: m.from, at: new Date(m.at), msg: m }))),
        // a text still "sending" whose message the live push already brought: shown once (unsent.ts)
        ...unconfirmed(pending, list, me, id).map((p) => itemOf(p, () => ({ key: `p${p.key}`, from: me, at: new Date(p.at), sending: p })))
    ], [list, pending, id, me, hiddenSet]);

    // recalled messages: a reply shows their words no more either
    const recalled = useMemo(() => new Set(list.filter((m) => m.recalled).map((m) => m.seq)), [list]);

    // everything loaded was deleted: what was said before it
    const bare = more && !cached && all.length > 0 && !list.length;
    // biome-ignore lint/correctness/useExhaustiveDependencies: another page may be empty as well (all is a trigger)
    useEffect(() => { if (bare) void loadOlder(id); }, [bare, all, id]);
    // what was opened of a message that is gone closes
    const deleted = useChat((s) => s.deleted[id]);
    useEffect(() => {
        if (!deleted) return;
        setMenu((x) => (deleted.has(x) ? 0 : x));
        setForward((x) => (deleted.has(x) ? 0 : x));
        setPhoto((x) => (x && [...deleted].some((seq) => x.src === path`/chat/files/${id}/${seq}`) ? null : x));
    }, [deleted, id]);

    // shot cards and shot codes in what is shown
    useEffect(() => {
        const ids = new Set<string>();
        const found = new Set<string>();
        for (const m of list) {
            if (m.recalled || m.system) continue;
            for (const s of m.shots || []) ids.add(s);
            for (const c of m.text.match(SHOT_CODE) || []) found.add(c.toUpperCase());
        }
        wantShots(id, [...ids], [...found]);
    }, [list, id]);

    // Measured before the new rows are there: earlier messages must not move what is being read
    const fromEnd = box.current ? box.current.scrollHeight - box.current.scrollTop : 0;
    const stick = box.current ? near(box.current) : true;
    // biome-ignore lint/correctness/useExhaustiveDependencies: keeps the scroll place whenever the list changes (items, more are triggers)
    useLayoutEffect(() => {
        const el = box.current!;
        const first = all[0]?.seq || 0;
        const was = shown.current;
        // a message looked for (a search result, the one a reply answers, the first unread one): shown once, when it is there. One
        // that was deleted, for everyone or by this person for themselves: the next one
        const wanted = focus?.conv === id && all.some((m) => m.seq === focus.seq) ? items.find((x) => x.msg && x.msg.seq >= focus.seq)?.msg?.seq : 0;
        if (wanted) { show(wanted); focusShown(focus!.n); }
        else if (was.toEnd !== toEnd) el.scrollTop = el.scrollHeight;
        else if (was.first && first < was.first) el.scrollTop = el.scrollHeight - fromEnd;
        // newer ones loaded under an old message: read on from here
        else if (stick && !was.behind) el.scrollTop = el.scrollHeight;
        shown.current = { first, toEnd, behind };
        look(el);
    }, [items, more, behind, toEnd, all, fromEnd, stick, focus]);
    // the window got smaller (on-screen keyboard, the box of a long message)
    const looking = useRef(look);
    looking.current = look;
    useEffect(() => {
        const el = box.current!;
        const ro = new ResizeObserver(() => { if (atEnd.current) el.scrollTop = el.scrollHeight; looking.current(el); });
        ro.observe(el);
        return () => ro.disconnect();
    }, []);
    // a click elsewhere closes a message's menu
    useEffect(() => {
        if (!menu) return;
        const h = (e: Event) => { if (!(e.target as Element).closest?.('.ch-actions, .ch-row.has-menu')) setMenu(0); };
        document.addEventListener('click', h, true);
        return () => document.removeEventListener('click', h, true);
    }, [menu]);
    const onImage = useRef(() => {
        if (held.current) rowOf(held.current)?.scrollIntoView({ block: 'center' });
        else if (atEnd.current && box.current) box.current.scrollTop = box.current.scrollHeight;
    }).current;
    const onPhoto = useRef((src: string, name: string) => setPhoto({ src, name })).current;

    let day = '';
    let from = '';
    let last = 0;
    let system = false;
    const blank = loaded && !items.length && !(more && !list.length);
    return (
        <>
        {cached && <p className="ch-copy" role="status">{t('chat.Messages.fromCopy')}</p>}
        <div className="ch-msgs" ref={box} tabIndex={-1} style={{ overflowAnchor: 'none' }}
            onWheel={() => { held.current = 0; }}
            onScroll={(e) => {
                const el = e.currentTarget;
                look(el);
                // (not from the copy on this PC: only the site has older ones, and the button says so)
                if (el.scrollTop < 40 && more && all.length && !cached) void loadOlder(id);
            }}>
            {more && <button type="button" className="btn btn-small ch-more" onClick={() => void loadOlder(id)}>{t('chat.Messages.loadEarlierMessages')}</button>}
            {!loaded && !failed && <Loading />}
            {!loaded && failed && (
                <div className="ch-blank" role="alert">
                    <p>{failed.text}</p>
                    <button type="button" className="btn btn-small" onClick={() => void reopen(id)}>{t('common.tryAgain')}</button>
                </div>
            )}
            {blank && <Hello id={id} title={title} />}
            {items.map((item) => {
                const k = dayKey(item.at);
                const newDay = k !== day;
                const isSystem = Boolean(item.msg?.system) || item.from === 'system';
                const group = newDay || isSystem || system || from !== item.from || item.at.getTime() - last >= GROUP_MS;
                day = k; from = item.from; last = item.at.getTime(); system = isSystem;
                const mine = item.from === me;
                const m = item.msg;
                return (
                    <Fragment key={item.key}>
                        {newDay && <div className="ch-day">{dayLabel(item.at)}</div>}
                        {isSystem && m ? <SystemCard m={m} conv={id} menu={menu === m.seq} onMenu={setMenu} /> : (
                            <>
                                {group && (
                                    <div className={cx('ch-group-head', mine && 'is-mine')}>
                                        {!mine && <Face id={item.from} initials={(m?.fromName || '?').slice(0, 1).toUpperCase()} photo={m?.fromPhoto || ''} className="ch-av is-xs" />}
                                        {!mine && <b>{m?.fromName}</b>}
                                        <time>{clock(item.at)}</time>
                                    </div>
                                )}
                                <Bubble conv={id} item={item} mine={mine} codes={codes} shots={shots}
                                    read={Boolean(m) && mine && peerRead >= m!.seq}
                                    readers={m && mine && readersOf ? readersOf(m.seq) : undefined}
                                    canChange={Boolean(m && mine && m.changeUntil && Date.parse(m.changeUntil) > now && !m.recalled)}
                                    menu={Boolean(m) && menu === m!.seq} hit={Boolean(m) && hit === m!.seq} answersGone={recalled.has((m || item.sending)?.reply?.seq || 0)}
                                    onMenu={setMenu} onImage={onImage} onPhoto={onPhoto} onHide={onHide} onJump={onJump} onForward={onForward} />
                            </>
                        )}
                    </Fragment>
                );
            })}
            {behind && (
                <div className="ch-chips ch-gap">
                    <button type="button" className="btn btn-small" onClick={() => void loadNewer(id)}>{t('chat.Messages.loadNewerMessages')}</button>
                    <button type="button" className="btn btn-small" onClick={() => void openConv(id)}>{t('chat.Messages.latestMessages')}</button>
                </div>
            )}
            {forward > 0 && <ForwardDialog conv={id} seq={forward} onClose={() => setForward(0)} />}
            {photo && (
                <Dialog className="ch-lightbox" label={photo.name} onClose={() => setPhoto(null)}>
                    <header><b>{photo.name}</b><a className="ch-x" href={`${photo.src}?download=1`} data-native download={photo.name} title={t('chat.Messages.download')} aria-label={t('chat.Messages.download')}><Ic name="download" /></a><IconButton className="ch-x" label={t('common.close')} onClick={() => setPhoto(null)} /></header>
                    <img src={photo.src} alt={photo.name} />
                </Dialog>
            )}
        </div>
        {unread > 0 && loaded && !endShown && (
            <div className="ch-to-new"><button type="button" className="btn btn-small" onClick={toNew}><Ic name="chevron" />{t('chat.Messages.newMessages', { n: unread })}</button></div>
        )}
        </>
    );
}
