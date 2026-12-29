import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { t } from '../../shared/i18n/i18n';
import { useNow } from '../../shared/lib/hooks';
import { path } from '../../shared/lib/path';
import { unconfirmed } from './unsent';
import { cx, Ic, IconButton } from '../../shared/ui/bits';
import { Dialog } from '../../shared/ui/overlay';
import { Loading } from '../../shared/ui/ScreenState';
import { clock, dayKey, dayLabel, Face } from './parts';
import { firstUnread, focusShown, loadNewer, loadOlder, openConv, reopen, loadReplies, sayAtEnd, setDraft, SHOT_CODE, useChat, wantShots, type Msg, type Pending, type ReadMark } from './store';
import { ForwardDialog } from './extras';
import { readHidden, saveHidden } from './hidden';
import { Bubble, type Item, NO_CODES, type Readers, SystemCard } from './Bubble';

const NONE: Msg[] = [];
const near = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight < 120;
const GROUP_MS = 5 * 60000;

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
    // a recalled or deleted message leaves nothing to see
    const list = useMemo(() => (all.some((m) => m.recalled) ? all.filter((m) => !m.recalled) : all), [all]);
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
    const recalled = useMemo(() => new Set(all.filter((m) => m.recalled).map((m) => m.seq)), [all]);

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
            if (m.system) continue;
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
                                    canChange={Boolean(m && mine && m.changeUntil && Date.parse(m.changeUntil) > now)}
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
