import { FestivalBanner } from '../../shared/ui/FestivalBanner';
import { getLang } from '../../shared/i18n/i18n';
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useMounted } from '../../shared/lib/hooks';
import { ApiError, getJson } from '../../shared/lib/api';
import { t } from '../../shared/i18n/i18n';
import { Badge, cx, Ic } from '../../shared/ui/bits';
import { Menu } from '../../shared/ui/overlay';
import { findPeople, lookAtPeople, roleTag, useAccountName, usePeopleList, type Directory, type PersonRow } from './people';
import { PeopleGroups } from './PeopleGroups';
import { isGif } from './art';
import { directChat } from './directChat';
import { Face, peerOf, shortTime, Typing } from './parts';
import { w } from '../../shared/i18n/words';
import { hw } from '../hub/words';
import { isListed, loadFailed, loadList, reason, retryList, togglePin, useChat, waitingIn, waitsWith, type Conv, type Last } from './store';

/** The line under the name: who wrote last and what */
function previewOf(last: Last | null, me: string): ReactNode {
    if (!last) return <span className="ch-preview is-none">{t('chat.ChatList.noMessagesYet')}</span>;
    const who = last.from === me ? `${t('chat.ChatList.you')}: ` : '';
    let body: ReactNode;
    if (last.deleted || last.recalled) return <span className="ch-preview"><i>{t('chat.Messages.messageDeleted')}</i></span>;
    if (last.system) body = systemLabel(last.system);
    else if (last.card) body = last.card === 'invite' ? hw().teamInvite : hw().teamRequest;
    else if (last.unreadable) body = <i>{t('chat.Messages.unreadable')}</i>;
    else if (last.text) body = last.text.split('\n')[0];
    else if (last.voice) body = <><Ic name="mic" className="ch-line-ic" />{t('chat.Messages.voiceMessage')}</>;
    else if (last.file && isGif(last.file)) body = 'GIF';
    else if (last.file) body = <><Ic name="clip" className="ch-preview-ic" />{last.file}</>;
    else body = t('chat.ChatList.shot');
    return <span className="ch-preview">{who}{body}</span>;
}
/** A message of one's own that waits here, in one line: its words, else what it is */
function ownWords(m: ReturnType<typeof waitsWith>) {
    if (!m) return '';
    if (m.voice) return t('chat.Messages.voiceMessage');
    if (m.studio) return w().shotPreviewTitle;
    return m.text.trim().split('\n')[0] || (m.file && isGif(m.file.name) ? 'GIF' : m.file?.name) || m.shots.map((s) => s.code).join(', ');
}
export function systemLabel(kind: string) {
    if (kind === 'delivery') return t('chat.ChatList.systemDelivery');
    if (kind === 'approved') return t('chat.ChatList.systemApproved');
    if (kind === 'changes') return t('chat.ChatList.systemChanges');
    if (kind === 'group') return t('chat.ChatList.systemGroup');
    if (kind === 'call') return t('calls.chatCall');
    if (kind === 'call-missed') return t('calls.chatMissed');
    if (kind === 'hall') return hw().projectCard;
    return t('chat.ChatList.systemNotice');
}

type Section = 'pinned' | 'groups' | 'team' | 'clients' | 'others' | 'direct';
function sectionOf(c: Conv, me: string, pins: Set<string>, d: Directory | null, byId: Map<string, PersonRow>): Section {
    if (pins.has(c.id)) return 'pinned';
    if (c.type === 'group' || c.type === 'board') return 'groups';
    if (!d) return 'direct';
    const p = byId.get(peerOf(c, me));
    if (p && d.ownTeam && p.groups.some((g) => g.key === d.ownTeam)) return 'team';
    if (p && p.groups.some((g) => g.kind === 'client')) return 'clients';
    return 'others';
}
const ORDER: Section[] = ['pinned', 'groups', 'team', 'clients', 'others', 'direct'];

function Row({ c, me, on, pinned, role, onOpen, onHide }: { c: Conv; me: string; on: boolean; pinned: boolean; role: string; onOpen: () => void; onHide: () => void }) {
    const atMe = useChat((s) => Boolean(s.mentions[c.id]));
    // what this person has not finished here: a message that did not go, or one they began to write (not while it is open)
    const waiting = useChat((s) => waitingIn(s, c.id));
    const mark = on && waiting === 'draft' ? '' : waiting;
    // its words stand where the last message would (which counts when it is new)
    const own = useChat((s) => (mark ? ownWords(waitsWith(s, c.id)) : ''));
    return (
        <li className="ch-list-row" data-chat={c.id} data-type={c.type}>
            <button type="button" className={cx('ch-item', on && 'is-on', c.unread > 0 && 'is-unread')} onClick={onOpen} aria-current={on || undefined}>
                <Face id={c.type === 'group' || c.type === 'board' ? c.id : peerOf(c, me)} initials={c.initials} photo={c.photo} online={Boolean(c.online)} />
                <span className="ch-item-mid">
                    <span className="ch-item-top">
                        <b>{c.title}</b>
                        {role && <span className="ch-role">{role}</span>}
                        {pinned && <Ic name="pin" className="ch-pinned" />}
                        <time>{c.last ? shortTime(c.last.at) : ''}</time>
                    </span>
                    <span className="ch-item-bottom">
                        {atMe && <span className="dk-at-me">{w().atYou}</span>}
                        {mark && <span className={`ch-mark is-${mark}`}>{mark === 'unsent' ? t('chat.ChatList.notSent') : t('chat.ChatList.draft')}</span>}
                        {c.typing.length > 0 ? <Typing /> : own && !c.unread ? <span className="ch-preview">{own}</span> : previewOf(c.last, me)}
                        <Badge n={c.unread} />
                    </span>
                </span>
            </button>
            <Menu className="row-menu ch-row-menu" summaryClass="ch-row-more" label={t('chat.ChatList.moreFor', { title: c.title })} title={t('common.moreActions')} summary="⋯">
                {(close) => (
                    <div className="row-menu-list" role="menu">
                        <button type="button" role="menuitem" onClick={() => { close(); togglePin(c.id); }}><Ic name="pin" />{pinned ? t('chat.ChatList.unpin') : t('chat.ChatList.pin')}</button>
                        <button type="button" role="menuitem" onClick={() => { close(); onHide(); }}><Ic name="eye-off" />{t('chat.dialogs.hideConversation')}</button>
                    </div>
                )}
            </Menu>
        </li>
    );
}

type Found = { conversation: string; seq: number; from: string; fromName: string; at: string; snippet: string };

/** Message search in one conversation (≥ 2 characters): newest first, 50 at a time */
export function useSearch(q: string, conv: string) {
    const inConv = `&conversation=${encodeURIComponent(conv)}`;
    // limited: too many searches in a short time (429): said so instead of "search failed"; partial: the site did not look
    // through all the old messages
    const deleted = useChat((s) => s.deleted);
    const [s, setS] = useState<{ q: string; results: Found[]; more: boolean; busy: boolean; failed: boolean; limited?: boolean; partial?: boolean }>({ q: '', results: [], more: false, busy: false, failed: false });
    useEffect(() => {
        const query = q.trim();
        if (query.length < 2) { setS({ q: '', results: [], more: false, busy: false, failed: false }); return; }
        let live = true;
        setS((x) => ({ ...x, busy: true }));
        const timer = setTimeout(() => {
            getJson<{ results: Found[]; more: boolean; notSearched?: boolean }>(`/chat/api/search?q=${encodeURIComponent(query)}${inConv}`)
                .then((d) => { if (live) setS({ q: query, results: d.results, more: d.more, busy: false, failed: false, partial: Boolean(d.notSearched) }); })
                .catch((err) => { if (live) setS({ q: query, results: [], more: false, busy: false, failed: true, limited: err instanceof ApiError && err.status === 429 }); });
        }, 300);
        return () => { live = false; clearTimeout(timer); };
    }, [q, inConv]);
    const moreBusy = useRef(false);
    const loadMore = () => {
        if (moreBusy.current) return;
        moreBusy.current = true;
        const { q: query, results: { length: offset } } = s;
        getJson<{ results: Found[]; more: boolean }>(`/chat/api/search?q=${encodeURIComponent(query)}&offset=${offset}${inConv}`)
            // a new search (or another page) landed meanwhile: this page no longer fits
            .then((d) => setS((x) => (x.q === query && x.results.length === offset ? { ...x, results: [...x.results, ...d.results], more: d.more } : x)), () => {})
            .finally(() => { moreBusy.current = false; });
    };
    // (what was deleted since is not to be read here either)
    return { ...s, results: s.results.filter((r) => !deleted[r.conversation]?.has(r.seq)), loadMore };
}

/** The found text with the words looked for marked */
function Snippet({ text, q }: { text: string; q: string }) {
    const at = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
    if (at < 0) return <>{text}</>;
    return <>{text.slice(0, at)}<mark>{text.slice(at, at + q.length)}</mark>{text.slice(at + q.length)}</>;
}

export function FoundRow({ r, q, onOpen }: { r: Found; q: string; onOpen: () => void }) {
    return (
        <li>
            <button type="button" className="ch-found" onClick={onOpen}>
                <span className="ch-item-top"><small>{r.fromName}</small><time>{shortTime(r.at)}</time></span>
                <span className="ch-found-text"><Snippet text={r.snippet} q={q} /></span>
            </button>
        </li>
    );
}

/** A press on a person opens the chat with them, made when there is none yet. busy: whose is being opened */
function useDirect(onOpen: (id: string) => void) {
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');
    const alive = useMounted();
    async function start(id: string) {
        if (busy) return;
        setBusy(id);
        setError('');
        try {
            const chat = await directChat(id);
            onOpen(chat);
            void loadList().catch(() => {});
        } catch (err) {
            if (alive()) setError(reason(err));
        }
        if (alive()) setBusy('');
    }
    return { busy, error, start };
}

/** No chats yet: who to write to first (the own team's leader, then studio staff such as admins), one press each */
function Suggest({ people, onOpen }: { people: Directory | null; onOpen: (id: string) => void }) {
    const { busy, error, start } = useDirect(onOpen);
    if (!people) return null;
    const has = (kind: (g: PersonRow['groups'][number]) => boolean) => people.people.filter((p) => p.groups.some(kind));
    const list = [...has((g) => g.key === people.ownTeam && Boolean(g.lead)), ...has((g) => g.kind === 'staff')]
        .filter((p, i, all) => all.findIndex((x) => x.id === p.id) === i).slice(0, 3);
    if (!list.length) return null;
    return (
        <div className="ch-suggest">
            <p>{t('chat.ChatList.suggestWho')}</p>
            <ul>
                {list.map((p) => (
                    <li key={p.id}>
                        <button type="button" className="ch-suggest-btn" disabled={Boolean(busy)} aria-busy={busy === p.id || undefined} onClick={() => void start(p.id)}>
                            <Face id={p.id} initials={p.initials} photo={p.photo} className="ch-av is-sm" />
                            <span><b>{p.name}</b>{roleTag(p) && <small>{roleTag(p)}</small>}</span>
                        </button>
                    </li>
                ))}
            </ul>
            {error && <p className="ch-notice" role="alert">{error}</p>}
        </div>
    );
}

/** The list of people did not load */
const Contacts = ({ retry }: { retry: () => void }) => (
    <p className="ch-notice" role="alert">{loadFailed()} <button type="button" className="btn" onClick={retry}>{t('chat.dialogs.retryLoadingContacts')}</button></p>
);

export function ChatList({ me, search, onOpen, onHide }: {
    me: string; search: RefObject<HTMLInputElement | null>; onOpen: (id: string) => void; onHide: (c: Conv) => void;
}) {
    const convs = useChat((s) => s.convs);
    const ready = useChat((s) => s.ready);
    const listFailed = useChat((s) => s.listFailed);
    const kept = useChat((s) => s.kept);
    const current = useChat((s) => s.current);
    const pins = useChat((s) => s.pins);
    const contacts = usePeopleList();
    const people = contacts.people;
    const [filter, setFilter] = useState('');
    const typed = filter.trim();
    const q = typed.toLowerCase();
    const account = useAccountName(typed);
    const direct = useDirect((id) => { setFilter(''); onOpen(id); });
    const label = t('chat.dialogs.searchTeamsOrNames');

    // the people by id, once per directory (not a search through everyone for every row on every key typed)
    const byId = useMemo(() => new Map((people?.people || []).map((p) => [p.id, p])), [people]);
    const listed = useMemo(() => convs.filter(isListed), [convs]);
    // only what is unread; the one being read stays while it is open
    const [unread, setUnread] = useState(false);
    const waiting = listed.filter((c) => c.unread > 0).length;
    const shown = useMemo(() => listed.filter((c) => (q ? c.title.toLowerCase().includes(q) : !unread || c.unread > 0 || c.id === current)), [listed, q, unread, current]);
    const sections = useMemo(() => {
        const pinSet = new Set(pins);
        const out = new Map<Section, Conv[]>();
        for (const c of shown) {
            const s = sectionOf(c, me, pinSet, people, byId);
            if (!out.has(s)) out.set(s, []);
            out.get(s)!.push(c);
        }
        // pinned in the order they were pinned
        out.get('pinned')?.sort((a, b) => pins.indexOf(a.id) - pins.indexOf(b.id));
        return out;
    }, [shown, me, pins, people, byId]);
    const role = (c: Conv) => (c.type === 'direct' ? roleTag(byId.get(peerOf(c, me))) : ''); // (a group has none)
    const nothing = ready && !listed.length;
    // people and teams beside the chats above: who has one there is not listed again
    const found = useMemo(() => {
        if (!q || !people) return [];
        return findPeople(people, typed, account.id, new Set(shown.filter((c) => c.type === 'direct').map((c) => peerOf(c, me))));
    }, [q, typed, people, account.id, shown, me]);
    return (
        <aside className="ch-side" aria-label={t('chat.ChatList.conversations')}>
            <div className="ch-side-top">
                <input ref={search} className="ch-search" type="search" placeholder={label} aria-label={label} value={filter} onFocus={() => void lookAtPeople()} onChange={(e) => setFilter(e.target.value)} />
            </div>
            {!q && listed.length > 0 && (
                <div className="dk-chips ch-filter" role="group" aria-label={t('chat.ChatList.show')}>
                    <button type="button" className={cx(!unread && 'is-on')} aria-pressed={!unread} onClick={() => setUnread(false)}>{t('chat.ChatList.all')}</button>
                    <button type="button" className={cx(unread && 'is-on')} aria-pressed={unread} onClick={() => setUnread(true)}>{t('chat.ChatList.unread')}<Badge n={waiting} /></button>
                </div>
            )}
            <div className="ch-list-scroll">
                {!q && <FestivalBanner lang={getLang()} />}
                {!q && !ready && (listFailed
                    ? <p className="ch-notice" role="alert">{w().chatsFailed} <button type="button" className="btn" onClick={retryList}>{t('common.tryAgain')}</button></p>
                    : <p className="ch-list-none" role="status">{w().chatsLoading}</p>)}
                {ORDER.map((s) => {
                    const list = sections.get(s) || [];
                    if (!list.length) return null;
                    return (
                        <section key={s} className="ch-sec" aria-label={t(`chat.ChatList.section.${s}`)}>
                            <h2 className="ch-sec-head">{t(`chat.ChatList.section.${s}`)}</h2>
                            <ul className="ch-list">
                                {list.map((c) => <Row key={c.id} c={c} me={me} on={c.id === current} pinned={s === 'pinned'} role={role(c)} onOpen={() => onOpen(c.id)} onHide={() => onHide(c)} />)}
                            </ul>
                        </section>
                    );
                })}
                {found.length > 0 && (
                    <section className="ch-sec" aria-label={t('chat.ChatList.people')}>
                        <h2 className="ch-sec-head">{t('chat.ChatList.people')}</h2>
                        <PeopleGroups groups={found} busy={direct.busy} onPick={(id) => void direct.start(id)} />
                    </section>
                )}
                {direct.error && <p className="ch-notice" role="alert">{direct.error}</p>}
                {q && !people && contacts.failed && <Contacts retry={contacts.retry} />}
                {q && !found.length && ((!people && !contacts.failed) || (!shown.length && account.asking)) && <p className="ch-list-none" role="status">{t('chat.ChatList.searching')}</p>}
                {q && people && !shown.length && !found.length && !account.asking && <p className="ch-list-none" role="status">{t('chat.dialogs.noOneMatchesThatName')}</p>}
                {!q && unread && listed.length > 0 && !shown.length && <p className="ch-list-none">{t('chat.ChatList.noUnread')}</p>}
                {nothing && !q && kept && <p className="ch-list-none">{t('chat.ChatList.noneKept')}</p>}
                {nothing && !q && !kept && (
                    <div className="ch-list-empty">
                        <b>{t('chat.ChatList.noChatsYet')}</b>
                        <Suggest people={people} onOpen={onOpen} />
                        {contacts.failed && <Contacts retry={contacts.retry} />}
                        <p>{t('chat.ChatList.searchToMessage')}</p>
                    </div>
                )}
            </div>
        </aside>
    );
}
