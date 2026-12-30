// One message of a conversation: its words, files, quote, reactions, who read it, and its menu
import { askTranslation, Translate } from './Translate';
import { memo, useEffect, useRef, type ReactNode } from 'react';
import { t } from '../../shared/i18n/i18n';
import { fmtBytes } from '../../shared/lib/format';
import { splitLinks } from '../../shared/lib/links';
import { usePicture } from '../../shared/lib/live';
import { path } from '../../shared/lib/path';
import { useMenuKeys } from '../../shared/ui/menuKeys';
import { placeMessageMenu } from './messageMenu';
import { cx, Ic } from '../../shared/ui/bits';
import { w } from '../../shared/i18n/words';
import { confirm, toast } from '../../shared/ui/overlay';
import { isGif, isOneIcon } from './art';
import { BigIcon } from './BigIcon';
import { useFileUrl } from './useFileUrl';
import { systemLabel } from './ChatList';
import { clock } from './parts';
import { ShotCard, ShotChip } from './Shots';
import { ChatCard } from '../hub/cards';
import { getJson } from '../../shared/lib/api';
import { replaceMsg } from './state';
import { cancelPending, deleteMsg, discardPending, editPending, recallMsg, retry, SHOT_CODE, startEdit, startReply, type Msg, type Pending, type Shot } from './store';
import { Forwarded, ReactRow, Reactions, ReplyQuote, VoiceNote } from './extras';

/** A card was answered: its message again, with where it stands now */
const renewCard = (conv: string, seq: number) => void getJson<{ message?: Msg }>(path`/chat/api/c/${conv}/messages/${seq}`)
    .then((d) => { if (d?.message) replaceMsg(conv, d.message); }, () => {});

export const NO_CODES: Record<string, Shot | null> = {};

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

export type Item = { key: string; from: string; at: Date; msg?: Msg; sending?: Pending };

/** Group: who of the other members has read one's own message (names joined, so the memoised bubble keeps still) */
export type Readers = { count: number; total: number; names: string; waiting: string };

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

/** A GIF of the picker on its way: the picture itself, from what is being sent */
function GifGoing({ file, onImage }: { file: File; onImage: () => void }) {
    const url = useFileUrl(file);
    return <span className="ch-photo">{url && <img src={url} alt={file.name} onLoad={onImage} />}</span>;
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

export const Bubble = memo(function Bubble({ conv, item, mine, read, readers, codes, shots, canChange, menu, hit, answersGone, onMenu, onImage, onPhoto, onHide, onJump, onForward }: BubbleProps) {
    const { msg, sending } = item;
    const up = sending?.file || sending?.studio; // a file on its way
    const sendingText = sending && !sending.failed && (!up || sending.gif);
    const { quote, body } = quoteOf(msg ? msg.text : sending!.text);
    const text = msg ? msg.text : sending!.text;
    const file = msg?.file;
    const href = msg ? path`/chat/files/${conv}/${msg.seq}` : '';
    const cards = msg ? (msg.shots || []).map((id) => shots[id]).filter((s): s is Shot => Boolean(s)) : sending!.shots;
    const press = useRef<ReturnType<typeof setTimeout>>(undefined);
    useEffect(() => () => clearTimeout(press.current), []);
    const expired = Boolean(file && (file.expired || msg?.fileExpired));
    const photo = Boolean(file?.image && !expired && !text && !cards.length && !msg?.reply && !msg?.forwarded);
    // an icon or a GIF sent alone: large, without the bubble
    const alone = !cards.length && !msg?.reply && !sending?.reply && !msg?.forwarded && !msg?.card && !msg?.unreadable;
    const icon = alone && !file && !up && isOneIcon(text);
    const gif = alone && !text && (sending ? Boolean(sending.gif) : photo && isGif(file!.name));
    const voice = Boolean(msg?.voice && file && !expired && !file.image);
    const longPress = msg ? {
        onTouchStart: () => { press.current = setTimeout(() => onMenu(msg!.seq), 500); },
        onTouchEnd: () => clearTimeout(press.current),
        onTouchMove: () => clearTimeout(press.current)
    } : {};
    return (
        <div className={cx('ch-row', mine && 'is-mine', hit && 'is-hit', menu && 'has-menu')} data-seq={msg?.seq} {...longPress}
            onContextMenu={msg ? (e) => { e.preventDefault(); onMenu(msg.seq); } : undefined}>
            <div className={cx('ch-bubble', photo && 'is-photo', (icon || gif) && 'is-bare')} title={clock(item.at)}>
                {msg?.forwarded && <Forwarded name={msg.forwarded.fromName || ''} />}
                {(msg?.reply || sending?.reply) && <ReplyQuote q={(msg?.reply || sending?.reply)!} gone={answersGone} onClick={msg?.reply ? () => onJump(msg.reply!.seq) : undefined} />}
                {sending?.studio && <span className="ch-photo is-up"><img src={sending.studio.preview} alt={w().shotPreviewTitle} onLoad={onImage} /></span>}
                {sending?.gif && <GifGoing file={sending.file as File} onImage={onImage} />}
                {sending && up && !sending.gif && (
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
                {icon ? <BigIcon icon={text.trim()} /> : body && <div className="ch-text"><Rich text={body} codes={codes} /></div>}
                {msg?.card && <ChatCard card={msg.card} onDone={() => renewCard(conv, msg.seq)} />}
                {body && msg && !icon && <Translate conv={conv} seq={msg.seq} text={body} own={mine} />}
                {cards.length > 0 && <div className="ch-shots">{cards.map((s) => <ShotCard key={s.id} s={s} />)}</div>}
                {(msg?.editedAt || (mine && (msg || sendingText))) && (
                    <span className="ch-meta">
                        {msg?.editedAt && <span className="ch-edited">{t('chat.Messages.edited')}</span>}
                        {mine && sendingText && <span className="ch-state">{t('chat.Messages.sending')}</span>}
                        {mine && msg && readers && <ReadCount r={readers} />}
                        {mine && msg && !readers && (
                            <span className={cx('ch-state ch-tick', read && 'is-read')} role="img" title={read ? t('chat.Messages.read') : t('chat.Messages.sent')} aria-label={read ? t('chat.Messages.read') : t('chat.Messages.sent')}>
                                <span aria-hidden="true">{read ? '✓✓' : '✓'}</span>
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
                            {mine && body && !icon && <button type="button" role="menuitem" onClick={() => { onMenu(0); askTranslation(conv, msg.seq); }}><Ic name="translate" />{w().translate}</button>}
                            {!expired && <button type="button" role="menuitem" onClick={() => { onMenu(0); onForward(msg.seq); }}><Ic name="forward" />{t('chat.Messages.forward')}</button>}
                            {canChange && msg.text && !file && <button type="button" role="menuitem" onClick={() => { onMenu(0); startEdit(conv, msg); }}><Ic name="pencil" />{t('chat.Messages.edit')}</button>}
                            {canChange && <button type="button" role="menuitem" className="is-danger" title={t('chat.Messages.recallHint')} onClick={() => {
                                onMenu(0);
                                void confirm(t('chat.Messages.recallQ'), { ok: t('chat.Messages.recall'), danger: true }).then((yes) => { if (yes) void recallMsg(conv, msg.seq); });
                            }}><Ic name="undo" />{t('chat.Messages.recall')}</button>}
                            {/* one Delete, and it is for everyone; only what one may not delete can be put away on this computer */}
                            {msg.mayDelete ? <DeleteForAll conv={conv} seq={msg.seq} onMenu={onMenu} /> : <button type="button" role="menuitem" className="is-danger" onClick={() => {
                                onMenu(0);
                                void confirm(t('chat.Messages.deleteForMeQ'), { ok: t('chat.Messages.deleteForMe'), danger: true }).then((yes) => { if (yes) onHide(msg.seq); });
                            }}><Ic name="eye-off" />{t('chat.Messages.deleteForMe')}</button>}
                        </>
                    )}
                </Actions>
            )}
        </div>
    );
});

/** A notice from the server (delivery, client sign-off or change request): a card in the middle */
export function SystemCard({ m, conv, menu, onMenu }: { m: Msg; conv: string; menu: boolean; onMenu: (seq: number) => void }) {
    const s = m.system;
    return (
        <div className={cx('ch-system', menu && 'has-menu')} data-seq={m.seq} onContextMenu={m.mayDelete ? (e) => { e.preventDefault(); onMenu(m.seq); } : undefined}>
            <b>{systemLabel(s?.kind || '')}</b>
            {!m.card && <p>{m.text}</p>}
            {m.card && <ChatCard card={m.card} onDone={() => renewCard(conv, m.seq)} />}
            {s?.note && <p className="ch-system-note">{s.note}</p>}
            <span className="ch-system-foot">
                <time>{clock(new Date(m.at))}</time>
                {s?.url && <a href={s.url}>{t('chat.Messages.openProject')} ↗</a>}
            </span>
            {m.mayDelete && <Actions seq={m.seq} menu={menu} onMenu={onMenu}><DeleteForAll conv={conv} seq={m.seq} onMenu={onMenu} /></Actions>}
        </div>
    );
}
