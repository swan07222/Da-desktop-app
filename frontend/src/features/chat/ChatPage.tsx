import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../../shared/i18n/i18n';
import { useEvent } from '../../shared/lib/hooks';
import { onShown, useConnected, useLive, usePoll } from '../../shared/lib/live';
import { Ic, IconButton } from '../../shared/ui/bits';
import { NoticeFeed } from '../notices/Bell';
import { Menu, toast } from '../../shared/ui/overlay';
import { Shell } from '../shell/Shell';
import { ChatList, FoundRow, useSearch } from './ChatList';
import { Composer } from './Composer';
import { Messages } from './Messages';
import { forgetPeople, GroupDialog, GroupInfoDialog, HideDialog, PeopleDialog, roleTag, usePeople } from './dialogs';
import { Face, peerOf, presence, ProjectFace, Typing } from './parts';
import { CallButton } from '../calls/CallLayer';
import { chatIdOf, chatPath, stay } from '../../app/router';
import { hw } from '../hub/words';
import {
    addFiles, chatShown, closeConv, hookDrafts, loadList, markRead, openConv, poll, sayNotices, start, togglePin, typingHint, useChat, type Conv
} from './store';

type Props = { me: string; admin: boolean; open: string };
const NOTICES = 'notices';
type Dlg = { kind: 'people' } | { kind: 'hide'; conv: Conv } | { kind: 'group' } | { kind: 'info'; conv: Conv } | { kind: 'invite'; conv: Conv } | null;

/** Search inside the open conversation (the server's search, only this conversation's results) */
function FindBar({ id, onPick, onClose }: { id: string; onPick: (seq: number) => void; onClose: () => void }) {
    const [q, setQ] = useState('');
    const found = useSearch(q, id);
    const mine = found.results;
    return (
        <div className="ch-find">
            <div className="ch-find-top">
                <input className="ch-search" type="search" autoFocus value={q} placeholder={t('page.chat.searchInConversation')} aria-label={t('page.chat.searchInConversation')}
                    onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }} />
                <IconButton label={t('common.close')} onClick={onClose} />
            </div>
            {q.trim().length >= 2 && (
                <ul className="ch-list ch-found-list">
                    {found.busy && !mine.length && <li className="ch-list-none">{t('chat.ChatList.searching')}</li>}
                    {!found.busy && found.failed && <li className="ch-list-none">{found.limited ? t('chat.store.tooManySearches') : t('common.thatDidNotWorkPlease')}</li>}
                    {!found.busy && !found.failed && !mine.length && <li className="ch-list-none">{t('chat.ChatList.noMessagesMatch')}</li>}
                    {mine.map((r) => <FoundRow key={r.seq} r={r} q={found.q} showTitle={false} onOpen={() => onPick(r.seq)} />)}
                    {found.more && <li><button type="button" className="btn btn-small ch-more" onClick={found.loadMore}>{t('chat.ChatList.moreResults')}</button></li>}
                    {found.partial && <li className="ch-list-none">{t('chat.ChatList.olderNotSearched')}</li>}
                </ul>
            )}
        </div>
    );
}

function Head({ conv, me, onBack, onFind, onHide, onInfo }: { conv: Conv | undefined; me: string; onBack: () => void; onFind: () => void; onHide: () => void; onInfo: () => void }) {
    const people = usePeople();
    const pinned = useChat((s) => Boolean(conv && s.pins.includes(conv.id)));
    const project = conv?.type === 'project';
    const group = conv?.type === 'group';
    // the projects channel: everyone reads it, nobody writes
    const board = conv?.type === 'board';
    const person = conv && !project && !group && !board ? people?.people.find((p) => p.id === peerOf(conv, me)) : undefined;
    const role = roleTag(person);
    const seen = conv && !group && !project && !board ? presence(conv.online, conv.lastSeen) : '';
    const sub = !conv ? '' : board ? hw().readOnly : group ? t('chat.dialogs.membersCount', { n: conv.members.length }) : project ? t('page.chat.projectChannel', { n: conv.members.length })
        : <>{role}{role && seen ? ' · ' : ''}<span className={conv.online ? 'is-online' : undefined}>{seen}</span></>;
    return (
        <header className="ch-head">
            <button className="ch-back" type="button" aria-label={t('page.chat.backToChats')} title={t('page.chat.backToChats')} onClick={onBack}><Ic name="arrow-left" /></button>
            {conv && (project || board ? <ProjectFace /> : <Face id={group ? conv.id : peerOf(conv, me)} initials={conv.initials} photo={conv.photo} online={Boolean(conv.online)} />)}
            <div className="ch-head-text">
                <b>{conv?.title}</b>
                <small>
                    {conv && conv.typing.length ? <Typing /> : sub}
                    {project && conv?.projectUrl && <> · <a href={conv.projectUrl}>{t('page.chat.openProject')}</a></>}
                </small>
            </div>
            {conv && !project && !group && !board && <CallButton conversationId={conv.id} otherIsClient={Boolean(person?.groups.some((g) => g.kind === 'client'))} />}
            {conv && (
                <Menu className="row-menu ch-head-menu" summaryClass="ch-head-more" label={t('common.moreActions')} title={t('common.moreActions')} summary="⋯">
                    {(close) => (
                        <div className="row-menu-list" role="menu">
                            {group && <button type="button" role="menuitem" onClick={() => { close(); onInfo(); }}><Ic name="chat" />{t('chat.dialogs.groupInfo')}</button>}
                            <button type="button" role="menuitem" onClick={() => { close(); onFind(); }}><Ic name="search" />{t('page.chat.searchInConversation')}</button>
                            <button type="button" role="menuitem" onClick={() => { close(); togglePin(conv.id); }}><Ic name="pin" />{pinned ? t('chat.ChatList.unpin') : t('chat.ChatList.pin')}</button>
                            <button type="button" role="menuitem" className="is-danger" onClick={() => { close(); onHide(); }}><Ic name="eye-off" />{t('chat.dialogs.hideConversation')}</button>
                        </div>
                    )}
                </Menu>
            )}
        </header>
    );
}

export default function Chat({ me, admin, open }: Props) {
    // this account's chats (another's are dropped), before the first paint
    useLayoutEffect(() => { start(me); forgetPeople(); }, [me]);
    const current = useChat((s) => s.current);
    const conv = useChat((s) => s.convs.find((c) => c.id === s.current));
    const notice = useChat((s) => s.notice);
    const readOnly = conv?.type === 'board';
    const convs = useChat((s) => s.convs);
    const loaded = useChat((s) => Boolean(s.msgs[s.current]));
    const lastSeq = useChat((s) => { const l = s.msgs[s.current]; return l && l.length ? l[l.length - 1].seq : 0; });
    const atEnd = useChat((s) => s.atEnd);
    const connected = useConnected();
    const [dlg, setDlg] = useState<Dlg>(null);
    const closeDlgOf = (id: string) => setDlg((x) => (x && 'conv' in x && x.conv.id === id ? null : x));
    const [noticesOn, setNoticesOn] = useState(false); // the notifications in place of a conversation
    const [find, setFind] = useState(false);
    const [drop, setDrop] = useState(false);
    const depth = useRef(0);
    const search = useRef<HTMLInputElement>(null);

    // ---------- which conversation: in the address, without loading the page again
    function go(id: string, seq = 0) {
        stay();
        const to = (id === NOTICES ? `/chat/c/${NOTICES}` : chatPath(id)) + location.search;
        history[to === location.pathname + location.search ? 'replaceState' : 'pushState']({ m3d: 1 }, '', to);
        show(id, seq);
    }
    function show(id: string, seq = 0) {
        setNoticesOn(id === NOTICES);
        sayNotices(id === NOTICES);
        setFind(false);
        if (id === NOTICES) closeConv(); else if (id) void openConv(id, seq); else closeConv();
    }
    // what is on the screen is read (markRead looks whether it was seen): asked again when anything about that changes
    const unread = conv?.unread || 0;
    // biome-ignore lint/correctness/useExhaustiveDependencies: recheck when the latest message arrives
    useEffect(() => {
        if (!current || !loaded || !unread || !atEnd) return;
        const read = () => markRead(current);
        read();
        window.addEventListener('focus', read);
        const off = onShown(read);
        return () => { window.removeEventListener('focus', read); off(); };
    }, [current, loaded, lastSeq, unread, atEnd]);

    // biome-ignore lint/correctness/useExhaustiveDependencies: sets the chat up once on mount with the page as it was opened
    useEffect(() => {
        hookDrafts();
        // on the screen from now on: a message that does not go is said in its chat, not in a corner
        chatShown(go);
        void loadList().catch(() => {});
        show(open);
        // before the router: it would load the page again
        const back = (e: PopStateEvent) => {
            // the router's own rule for a chat address (an id it would take, this page takes too)
            const id = chatIdOf(location.pathname);
            if (id === null) return;
            e.stopImmediatePropagation();
            stay();
            setDlg(null);
            show(id);
        };
        window.addEventListener('popstate', back, true);
        return () => { window.removeEventListener('popstate', back, true); chatShown(null); sayNotices(false); closeConv(); };
    }, []);

    // ---------- news: pushed over the live socket (or /live)
    const soon = useRef<ReturnType<typeof setTimeout>>(undefined);
    useLive('chat', (d) => {
        // out of a group (the store drops it): a dialog about it closes too
        if (d.gone) closeDlgOf(String(d.id));
        // someone typing changes no message: shown at once, nothing to fetch
        if (d.typing !== undefined) return typingHint(String(d.id || ''), Boolean(d.typing));
        clearTimeout(soon.current);
        soon.current = setTimeout(() => void poll(), 120);
    });
    // connected, the pushes bring news; who is online is not pushed, so the list is asked for every 15 s (as on the site);
    // without the connection every 10 s, not faster, so a site that is down is not asked again and again
    usePoll(poll, connected ? 15_000 : 10_000);
    useEffect(() => { if (connected) void poll(); }, [connected]);
    useEffect(() => () => clearTimeout(soon.current), []);
    useEvent('dragend', () => { depth.current = 0; setDrop(false); });

    const main = (
        <main id="main" className={`ch-shell${current || noticesOn ? ' is-open' : ''}`}>
            <h1 className="sr-only">{t('common.chat')}</h1>
            <ChatList me={me} search={search}
                onOpen={go} onHide={(c) => setDlg({ kind: 'hide', conv: c })} onNew={() => setDlg({ kind: 'people' })} />
            <section className="ch-main" aria-label={t('page.chat.messages')}
                onDragEnter={(e) => { if (current && !readOnly && e.dataTransfer.types.includes('Files')) { depth.current += 1; setDrop(true); } }}
                onDragLeave={() => { depth.current = Math.max(0, depth.current - 1); if (!depth.current) setDrop(false); }}
                onDragOver={(e) => { if (current && !readOnly) e.preventDefault(); }}
                onDrop={(e) => {
                    e.preventDefault();
                    depth.current = 0;
                    setDrop(false);
                    if (current && !readOnly) addFiles(current, [...e.dataTransfer.files]);
                }}>
                {noticesOn && (
                    <>
                        <header className="ch-head">
                            <button className="ch-back" type="button" aria-label={t('page.chat.backToChats')} onClick={() => go('')}><Ic name="arrow-left" /></button>
                            <span className="ch-av ch-av-notice" aria-hidden="true"><Ic name="bell" /></span>
                            <div className="ch-head-text"><b>{t('ui.Bell.title')}</b></div>
                        </header>
                        <div className="ch-notices"><NoticeFeed /></div>
                    </>
                )}
                {!current && !noticesOn && (
                    <div className="ch-blank">
                        <span className="ch-blank-ic" aria-hidden="true"><Ic name="chat" /></span>
                        <p>{t('page.chat.pickAChatOrStart')}</p>
                    </div>
                )}
                {current && (
                    <>
                        <Head conv={conv} me={me} onBack={() => go('')} onFind={() => setFind(true)} onHide={() => conv && setDlg({ kind: 'hide', conv })} onInfo={() => conv && setDlg({ kind: 'info', conv })} />
                        {find && <FindBar id={current} onClose={() => setFind(false)} onPick={(seq) => void openConv(current, seq)} />}
                        <Messages key={current} id={current} me={me} title={conv?.title || ''} />
                    </>
                )}
                {notice && <p className="ch-notice" role="alert">{notice}</p>}
                {current && (readOnly ? <p className="ch-readonly">{hw().readOnly}</p> : <Composer key={`w${current}`} id={current} title={conv?.title || ''} />)}
                {drop && <div className="ch-drop">{t('page.chat.dropToAttachTheFile')}</div>}
            </section>
            {dlg?.kind === 'people' && <PeopleDialog admin={admin} onClose={() => setDlg(null)} onPick={(id) => { setDlg(null); go(id); }} onGroup={() => setDlg({ kind: 'group' })} />}
            {dlg?.kind === 'group' && <GroupDialog onClose={() => setDlg(null)} onDone={(id) => { setDlg(null); go(id); }} />}
            {dlg?.kind === 'invite' && <GroupDialog convId={dlg.conv.id} have={dlg.conv.members.map((m) => m.id)} onClose={() => setDlg(null)} onDone={() => { setDlg(null); toast(t('chat.dialogs.invited')); }} />}
            {dlg?.kind === 'info' && <GroupInfoDialog conv={convs.find((c) => c.id === dlg.conv.id) || dlg.conv} me={me} onClose={() => setDlg(null)} onInvite={() => setDlg({ kind: 'invite', conv: dlg.conv })} onLeft={() => closeDlgOf(dlg.conv.id)} />}
            {dlg?.kind === 'hide' && (
                <HideDialog conv={dlg.conv} onClose={() => setDlg(null)} onDone={() => {
                    setDlg(null);
                    toast(t('page.chat.hidden'));
                    if (dlg.conv.id === current) go('');
                    setTimeout(() => search.current?.focus({ preventScroll: true }));
                }} />
            )}
        </main>
    );
    return <Shell>{main}</Shell>;
}
