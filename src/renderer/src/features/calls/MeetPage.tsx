import { useCallback, useEffect, useRef, useState } from 'react';
import { Shell } from '../shell/Shell';
import { calls, lobbyNext, useCalls, type CallView, type Lang, type LobbyPerson } from './callStore';
import { askAlerts, copyLink, errorKey } from './CallLayer';
import { DevicePicker, MeetingScreen, SpeakerCheck } from './MeetingScreen';
import { clock, downloadText, notesFileName, notesText, readLine, type MeetingNotes } from './meetingNotes';
import { usePeopleList } from '../chat/dialogs';
import { loadFailed } from '../chat/store';
import { ApiError, getJson, post, postJson } from '../../shared/lib/api';
import { fmtTime } from '../../shared/lib/format';
import { getLang, t } from '../../shared/i18n/i18n';
import { useShared } from '../../shared/lib/hooks';
import { useConnected, useLive, usePoll } from '../../shared/lib/live';
import { visit } from '../../app/router';
import { Avatar, cx, Ic } from '../../shared/ui/bits';
import { confirm, Modal, toast } from '../../shared/ui/overlay';

/**
 * Meetings (/meet): voice meeting rooms with a link to share, like other apps' meeting links. My rooms (made by me or
 * invited to), a new room, joining with a code; and a room's join screen (/meet/<code>): microphone check, the language I
 * speak, then in at once (creator, invited) or asking to join and waiting until a host lets me in. While I'm in it, the page
 * shows the meeting full-size (areas/calls/MeetingScreen); the corner call bar takes over when I browse to other pages.
 * Past meetings with captions on keep their notes: read here (each line in my language) or downloaded as a text file.
 */
type History = { id: string; startedAt: string; endedAt: string; minutes: number; people: number; notes: number };
type Room = {
    id: string; code: string; title: string; createdAt: string; mine: boolean; allowedIn: boolean;
    createdBy: LobbyPerson; invited: LobbyPerson[]; cohosts: string[]; amCohost: boolean;
    history: History[];
    live: { people: number; locked: boolean } | null;
    me: string; call: CallView | null;
};
type Props = { me: string; code: string; enabled: boolean; allowed: boolean };

const fail = (e: unknown) => toast.error(t(`calls.error.${errorKey((e as Error).message)}`));
// Beijing time, as everywhere on the site (the computer's own zone would show another hour)
const when = (iso: string) => fmtTime(iso);
/**
 * A room's state on its card: live now (people in it), or closed since its last meeting ended, or never held
 */
/** Listed: a meeting going on with people in it (or my own, just started), or one not held yet. One that has ended and has
 *  nobody in it is not shown */
export function shown(r: Pick<Room, 'live' | 'history' | 'mine'>): boolean {
    const s = roomState(r);
    return s.kind === 'never' || (s.kind === 'live' && (s.people > 0 || r.mine));
}

export function roomState(r: Pick<Room, 'live' | 'history'>): { kind: 'live'; people: number } | { kind: 'closed'; endedAt: string } | { kind: 'never' } {
    if (r.live) return { kind: 'live', people: r.live.people };
    const last = r.history.find((h) => h.endedAt) || r.history[0];
    return last ? { kind: 'closed', endedAt: last.endedAt || last.startedAt } : { kind: 'never' };
}
/** A code typed or pasted (a whole link, upper case, spaces): the code, or '' */
function codeOf(value: string) {
    const v = String(value || '').trim();
    const fromLink = v.match(/\/meet\/([A-Za-z-]+)/);
    const letters = (fromLink ? fromLink[1] : v).toLowerCase().replace(/[^a-z]/g, '');
    return letters.length === 10 ? `${letters.slice(0, 3)}-${letters.slice(3, 7)}-${letters.slice(7)}` : '';
}

export default function Meet({ code, enabled, allowed }: Props) {
    return (
        <Shell>
            <main id="main" className="ac-main">
                {!enabled || !allowed
                    ? <section className="ac-card ac-state"><h1>{t('calls.meet.title')}</h1><p>{allowed ? t('calls.meet.off') : t('calls.meet.notForYou')}</p></section>
                    : code ? <JoinScreen code={code} /> : <Rooms />}
            </main>
        </Shell>
    );
}

// ---------- My rooms ----------
function Rooms() {
    const [rooms, setRooms] = useState<Room[] | null>(null);
    const [making, setMaking] = useState(false);
    const [editing, setEditing] = useState<Room | null>(null);
    const [typed, setTyped] = useState('');
    // a list that could not be loaded is not "no meetings yet" (that invites making them twice)
    const [failed, setFailed] = useState(false);
    const load = useCallback(() => getJson<{ rooms: Room[] }>('/meet/api/rooms').then((r) => { setRooms(r.rooms.filter(shown)); setFailed(false); }, () => setFailed(true)), []);
    useEffect(() => { void load(); }, [load]);
    useLive('call', () => { void load(); });

    const go = (e: React.FormEvent) => {
        e.preventDefault();
        const c = codeOf(typed);
        if (!c) { toast.error(t('calls.meet.badCode')); return; }
        void visit(`/meet/${c}`);
    };
    const remove = async (r: Room) => {
        if (!(await confirm(t('calls.meet.deleteConfirm'), { danger: true, ok: t('calls.meet.delete') }))) return;
        try { await post(`/meet/api/rooms/${r.id}/delete`); void load(); } catch (e) { fail(e); }
    };

    return (
        <>
            <div className="meet-head">
                <div>
                    <h1>{t('calls.meet.title')}</h1>
                    <p className="meet-muted">{t('calls.meet.intro')}</p>
                </div>
                <div className="meet-row">
                    <form className="meet-code" onSubmit={go}>
                        <input className="meet-input" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="abc-defg-hij" aria-label={t('calls.meet.enterCode')} />
                        <button type="submit" className="btn">{t('calls.meet.joinCode')}</button>
                    </form>
                    <button type="button" className="btn btn-primary" onClick={() => setMaking(true)}><Ic name="plus" />{t('calls.meet.newMeeting')}</button>
                </div>
            </div>
            {!rooms && !failed && <p className="meet-muted">{t('calls.loading')}</p>}
            {!rooms && failed && (
                <section className="ac-card" role="alert">
                    <p>{t('calls.meet.listFailed')}</p>
                    <button type="button" className="btn" onClick={() => { setFailed(false); void load(); }}>{t('common.tryAgain')}</button>
                </section>
            )}
            {rooms && !rooms.length && <section className="ac-card"><p className="meet-muted">{t('calls.meet.none')}</p></section>}
            {rooms && rooms.length > 0 && (
                <ul className="meet-list">
                    {rooms.map((r) => (
                        <li key={r.id} className="ac-card meet-room">
                            <div className="meet-room-main">
                                <b>{r.title || t('calls.meet.untitled')}</b>
                                <small>{r.code} · {r.mine ? t('calls.meet.byYou') : t('calls.meet.by', { name: r.createdBy.name })}{r.mine && r.invited.length > 0 ? ` · ${t('calls.meet.invitedN', { n: r.invited.length })}` : ''}</small>
                            </div>
                            <RoomStateTag r={r} />
                            <div className="meet-actions">
                                <a className="btn btn-primary" href={`/meet/${r.code}`}>{t('calls.meet.join')}</a>
                                <button type="button" className="btn" onClick={() => copyLink(r.code)}><Ic name="link" />{t('calls.meet.copyLink')}</button>
                                {r.mine && <button type="button" className="btn" onClick={() => setEditing(r)}>{t('calls.meet.edit')}</button>}
                                {r.mine && <button type="button" className="btn" onClick={() => void remove(r)} aria-label={t('calls.meet.delete')} title={t('calls.meet.delete')}><Ic name="trash" /></button>}
                            </div>
                            {SHOW_ENDED && r.history.length > 0 && <History room={r} />}
                        </li>
                    ))}
                </ul>
            )}
            {making && <RoomForm onClose={() => setMaking(false)} onDone={(r) => { setMaking(false); void visit(`/meet/${r.code}`); }} />}
            {editing && <RoomForm room={editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); void load(); }} />}
        </>
    );
}

function RoomStateTag({ r }: { r: Room }) {
    const s = roomState(r);
    if (s.kind === 'live') return <span className="meet-live">{t('calls.meet.liveNow', { n: s.people })}</span>;
    if (!SHOW_ENDED) return null; // a meeting that has ended is not shown: no "closed since", no past meetings
    return <span className="meet-closed">{s.kind === 'closed' ? t('calls.meet.closedSince', { time: when(s.endedAt) }) : t('calls.meet.neverHeld')}</span>;
}

/** Ended meetings (the "closed since" tag and the past meetings with their notes) are left out of the list */
const SHOW_ENDED = false;
const HISTORY_SHOWN = 5;
/** A room's past meetings: the latest few, and all of them on request */
function History({ room }: { room: Room }) {
    const [all, setAll] = useState(false);
    const shown = all ? room.history : room.history.slice(0, HISTORY_SHOWN);
    return (
        <ul className="meet-history">
            {shown.map((h) => <HistoryLine key={h.id || h.startedAt} room={room} h={h} />)}
            {room.history.length > HISTORY_SHOWN && (
                <li>
                    <button type="button" className="meet-link" aria-expanded={all} onClick={() => setAll(!all)}>
                        {all ? t('calls.meet.showFewer') : t('calls.meet.showAll', { n: room.history.length })}
                    </button>
                </li>
            )}
        </ul>
    );
}

/** People for the invite list: those picked first (also when a search would hide them), then the others matching the search */
export function pickedFirst<P extends { id: string; name: string }>(people: P[], picked: string[], q: string): P[] {
    const query = q.trim().toLowerCase();
    const on = people.filter((p) => picked.includes(p.id));
    const rest = people.filter((p) => !picked.includes(p.id) && (!query || p.name.toLowerCase().includes(query)));
    return [...on, ...rest];
}

/** A past meeting: when, how long, how many; its notes (captions were on) open beneath, to read or download */
function HistoryLine({ room, h }: { room: Room; h: History }) {
    const [open, setOpen] = useState(false);
    const [notes, setNotes] = useState<MeetingNotes | null>(null);
    const [failed, setFailed] = useState(false);
    const lang: Lang = getLang() === 'en' ? 'en' : 'zh';
    const load = async () => {
        if (notes) return notes;
        setFailed(false);
        try {
            const n = await getJson<MeetingNotes>(`/meet/api/rooms/${room.id}/notes/${encodeURIComponent(h.id)}`);
            setNotes(n);
            return n;
        } catch (e) { setFailed(true); fail(e); return null; }
    };
    const download = async () => {
        const n = await load();
        if (n) downloadText(notesFileName(n), notesText(n, lang, `${n.title || t('calls.meet.untitled')} · ${when(n.startedAt)}`));
    };
    return (
        <li className="meet-history-item">
            <span>{when(h.startedAt)} · {h.minutes ? t('calls.meet.historyLine', { min: h.minutes, n: h.people }) : t('calls.meet.historyShort', { n: h.people })}</span>
            {h.notes > 0 && h.id && (
                <>
                    <button type="button" className="meet-link" aria-expanded={open} onClick={() => { setOpen(!open); if (!open) void load(); }}>
                        {open ? t('calls.meet.hideNotes') : t('calls.meet.notesN', { n: h.notes })}
                    </button>
                    <button type="button" className="meet-link" onClick={() => void download()}><Ic name="download" />{t('calls.meet.downloadNotes')}</button>
                </>
            )}
            {open && (
                <div className="meet-notes">
                    {!notes && !failed && <p className="meet-muted">{t('calls.loading')}</p>}
                    {!notes && failed && (
                        <p className="meet-muted" role="alert">{t('calls.meet.notesFailed')} <button type="button" className="meet-link" onClick={() => void load()}>{t('common.tryAgain')}</button></p>
                    )}
                    {notes && !notes.lines.length && <p className="meet-muted">{t('calls.meet.noNotes')}</p>}
                    {notes?.lines.map((l, i) => {
                        const { main, original } = readLine(l, lang);
                        return (
                            <p key={`${l.at}-${i}`} className="meet-note">
                                <time>{clock(l.at)}</time>
                                <b>{l.name}</b>
                                <span>{main}{original && <small>{original}</small>}</span>
                            </p>
                        );
                    })}
                </div>
            )}
        </li>
    );
}

/** A new room, or the creator's changes to one: title and who goes straight in (others with the link ask to join) */
function RoomForm({ room, onClose, onDone }: { room?: Room; onClose: () => void; onDone: (r: Room) => void }) {
    const me = useShared().me?.id || '';
    const { people: d, failed, retry } = usePeopleList();
    const [title, setTitle] = useState(room?.title || '');
    const [picked, setPicked] = useState<string[]>(room ? room.invited.map((p) => p.id) : []);
    const [cohosts, setCohosts] = useState<string[]>(room ? room.cohosts || [] : []);
    const [q, setQ] = useState('');
    const [busy, setBusy] = useState(false);
    const everyone = (d?.people || []).filter((p) => p.id !== me && !p.groups.some((g) => g.kind === 'client'));
    // the people picked first (a search keeps them in view too), then the rest by the search
    const rows = pickedFirst(everyone, picked, q);
    const chosen = picked.map((id) => everyone.find((p) => p.id === id)).filter((p): p is (typeof everyone)[number] => Boolean(p));
    const flip = (id: string) => {
        setPicked((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
        // not invited any more: not a co-host either
        if (picked.includes(id)) setCohosts((x) => x.filter((y) => y !== id));
    };
    const flipHost = (id: string) => setCohosts((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        try {
            const body = { title, accounts: picked, cohosts: cohosts.filter((id) => picked.includes(id)) };
            const r = await postJson<{ room: Room }>(room ? `/meet/api/rooms/${room.id}/edit` : '/meet/api/rooms', body);
            onDone(r.room);
        } catch (err) { fail(err); } finally { setBusy(false); }
    };
    return (
        <Modal title={room ? t('calls.meet.edit') : t('calls.meet.newMeeting')} onClose={onClose} className="call-add">
            <form onSubmit={save} className="meet-join">
                <label className="meet-row">
                    <span>{t('calls.meet.name')}</span>
                    <input className="meet-input" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} placeholder={t('calls.meet.namePlaceholder')} autoFocus data-autofocus />
                </label>
                <div>
                    <p className="meet-muted">{t('calls.meet.inviteHelp')} {t('calls.meet.cohostHelp')}</p>
                    {chosen.length > 0 && (
                        <div className="meet-chosen" role="group" aria-label={t('calls.meet.pickedN', { n: chosen.length })}>
                            <b>{t('calls.meet.pickedN', { n: chosen.length })}</b>
                            {chosen.map((p) => (
                                <button key={p.id} type="button" className="meet-chip" onClick={() => flip(p.id)} aria-label={t('calls.meet.unpick', { name: p.name })}>
                                    {p.name}{cohosts.includes(p.id) && <small> · {t('calls.meet.cohost')}</small>}<Ic name="x" />
                                </button>
                            ))}
                        </div>
                    )}
                    <input type="search" className="call-add-search" value={q} placeholder={t('calls.searchPeople')} aria-label={t('calls.searchPeople')} onChange={(e) => setQ(e.target.value)} />
                    <ul className="call-add-list meet-pick">
                        {!d && !failed && <li className="call-add-none">{t('calls.loading')}</li>}
                        {failed && <li className="call-add-none" role="alert">{loadFailed()} <button type="button" className="btn" onClick={retry}>{t('chat.dialogs.retryLoadingContacts')}</button></li>}
                        {d && !everyone.length && <li className="call-add-none">{t('calls.nobodyToAdd')}</li>}
                        {everyone.length > 0 && !everyone.some((p) => p.name.toLowerCase().includes(q.trim().toLowerCase())) && <li className="call-add-none">{t('chat.dialogs.noOneMatchesThatName')}</li>}
                        {rows.map((p) => (
                            <li key={p.id}>
                                <div className="meet-pick-row">
                                    <label className="call-add-row">
                                        <input type="checkbox" checked={picked.includes(p.id)} onChange={() => flip(p.id)} />
                                        <Avatar person={p} className="call-av" />
                                        <span>{p.name}<small>{p.group}</small></span>
                                    </label>
                                    {/* always there (greyed until the person is invited), so the row doesn't jump when ticked */}
                                    <label className={cx('meet-cohost', !picked.includes(p.id) && 'is-off')}>
                                        <input type="checkbox" checked={cohosts.includes(p.id)} disabled={!picked.includes(p.id)} onChange={() => flipHost(p.id)} />
                                        {t('calls.meet.cohost')}
                                    </label>
                                </div>
                            </li>
                        ))}
                    </ul>
                </div>
                <div className="call-add-foot">
                    <button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button>
                    <button type="submit" className="btn btn-primary" disabled={busy}>{room ? t('calls.meet.save') : t('calls.meet.create')}</button>
                </div>
            </form>
        </Modal>
    );
}

// ---------- A room's join screen ----------
function JoinScreen({ code }: { code: string }) {
    const me = useShared().me?.id || '';
    const [room, setRoom] = useState<Room | null>(null);
    /** why the room isn't shown: no such room, too many guesses, or it just didn't load */
    const [missing, setMissing] = useState<'' | 'missing' | 'tries' | 'failed'>('');
    const [step, setStep] = useState<'' | 'waiting' | 'notstarted' | 'joining'>('');
    const active = useCalls((x) => x.active);
    const lang = useCalls((x) => x.lang);
    const current = useCalls((x) => (x.active ? x.calls.find((c) => c.id === x.active!.id) || null : null));
    const inThis = Boolean(active && room?.call && active.id === room.call.id) || Boolean(active && room && current?.room?.id === room.id);

    const load = useCallback(async () => {
        try {
            const r = await getJson<{ room: Room }>(`/meet/api/r/${encodeURIComponent(code)}`);
            setRoom(r.room);
            setMissing('');
            return r.room;
        } catch (e) {
            // only the server's own 404 means the link is no good; a dropped connection or a restart does not
            setMissing((e as Error).message === 'too many tries' ? 'tries' : e instanceof ApiError && e.status === 404 ? 'missing' : 'failed');
            return null;
        }
    }, [code]);
    useEffect(() => { void load(); }, [load]);
    // the meeting I was in here ended (or I left it): what the join screen shows is out of date
    const wasIn = useRef(false);
    useEffect(() => {
        if (wasIn.current && !inThis) void load();
        wasIn.current = inThis;
    }, [inThis, load]);

    const enter = useCallback(async () => {
        setStep('joining');
        try {
            const r = await calls().enterRoom(code);
            setStep(r.state === 'joined' ? '' : r.state);
            await load();
        } catch (e) {
            setStep('');
            fail(e);
            void load();
        }
    }, [code, load]);

    // In the lobby or waiting for the meeting to start: news comes over the live connection (and a slow check as well)
    const waitingRef = useRef(step);
    waitingRef.current = step;
    const check = useCallback(async () => {
        const now = waitingRef.current;
        if (now !== 'waiting' && now !== 'notstarted') return;
        const r = await load();
        if (!r) return;
        const next = lobbyNext(now, r.me, Boolean(r.live));
        if (next === 'enter') await enter();
        else if (next === 'stop') setStep('');
    }, [load, enter]);
    useLive('call', () => { void check(); });
    // the slow check while waiting: not in a hidden tab, and not again while the last one is still on its way. Being let in
    // comes over the live connection ('call' above), so while it is up this is only a safety net for a half-open socket
    // (every 60 s, was 5 s); while it is down this is the only way to hear, and a person is waiting at the door, so every
    // 10 s (the slowest that still feels quick)
    const connected = useConnected();
    const waiting = step === 'waiting' || step === 'notstarted';
    usePoll(check, waiting ? (connected ? 60_000 : 10_000) : null);
    // leaving the page while waiting: stop asking
    useEffect(() => () => { if (waitingRef.current === 'waiting') void calls().cancelRoom(code); }, [code]);

    // a failed refresh of a room already shown (the slow check while waiting) keeps it on screen
    if (missing && !(missing === 'failed' && room)) {
        return (
            <section className="ac-card ac-state meet-join">
                <h1>{t('calls.meet.title')}</h1>
                <p role="alert">{missing === 'tries' ? t('calls.error.too-many-tries') : missing === 'failed' ? t('calls.meet.loadFailed') : t('calls.meet.missing')}</p>
                {missing === 'failed' && <button type="button" className="btn btn-primary" onClick={() => { setMissing(''); void load(); }}>{t('common.tryAgain')}</button>}
                <a className="btn" href="/meet">{t('calls.meet.back')}</a>
            </section>
        );
    }
    if (!room) return <p className="meet-muted">{t('calls.loading')}</p>;
    // in this meeting: the full meeting view
    if (inThis && current?.room) return <MeetingScreen call={current} me={me} />;

    const straightIn = room.allowedIn || room.me === 'admitted' || room.me === 'joined' || room.me === 'left' || room.me === 'ringing';
    // hosts get a sound and a notification when someone asks to join: the browser asks once, on this click
    const join = () => { if (straightIn) askAlerts(); markJoined(); void enter(); };
    return (
        <section className="ac-card meet-join">
            <a href="/meet" className="meet-muted"><Ic name="arrow-left" /> {t('calls.meet.back')}</a>
            <h1>{room.title || t('calls.meet.untitled')}</h1>
            <p className="meet-muted">
                {room.code} · {room.mine ? t('calls.meet.byYou') : t('calls.meet.by', { name: room.createdBy.name })}
                {room.live ? ` · ${t('calls.meet.liveNow', { n: room.live.people })}` : ` · ${t('calls.meet.notStarted')}`}
            </p>
            {inThis ? (
                <>
                    <p>{t('calls.meet.youreIn')}</p>
                    <div className="meet-row">
                        <button type="button" className="btn" onClick={() => copyLink(room.code)}><Ic name="link" />{t('calls.meet.copyLink')}</button>
                        <button type="button" className="btn" onClick={() => void calls().leave()}>{t('calls.leave')}</button>
                    </div>
                </>
            ) : step === 'waiting' ? (
                <>
                    <p className="meet-live" aria-live="polite">{t('calls.meet.asked')}</p>
                    <button type="button" className="btn" onClick={() => { void calls().cancelRoom(code); setStep(''); }}>{t('common.cancel')}</button>
                </>
            ) : step === 'notstarted' ? (
                <div className="meet-nohost" aria-live="polite">
                    <Ic name="clock" />
                    <div>
                        <b>{t('calls.meet.hostNotHere')}</b>
                        <p className="meet-muted">{t('calls.meet.waitForHost')}</p>
                    </div>
                    <button type="button" className="btn" onClick={() => setStep('')}>{t('common.cancel')}</button>
                </div>
            ) : (
                <>
                    {room.me === 'denied' && <p className="ac-state-tag is-bad">{t('calls.meet.denied')}</p>}
                    {room.me === 'removed' && <p className="ac-state-tag is-bad">{t('calls.meet.removed')}</p>}
                    {room.live?.locked && !straightIn && <p className="ac-state-tag is-bad">{t('calls.error.locked')}</p>}
                    {!room.live && !straightIn && (
                        <div className="meet-nohost">
                            <Ic name="clock" />
                            <div>
                                <b>{t('calls.meet.hostNotHere')}</b>
                                <p className="meet-muted">{t('calls.meet.hostNotHereHelp')}</p>
                            </div>
                        </div>
                    )}
                    <label className="meet-row" title={t('calls.myLanguageHint')}>
                        <span>{t('calls.myLanguage')}</span>
                        <select value={lang} onChange={(e) => { void calls().setLang(e.target.value as Lang).catch(() => {}); }}>
                            <option value="zh">中文</option>
                            <option value="en">English</option>
                        </select>
                    </label>
                    <p className="meet-muted">{t('calls.myLanguageHint')}</p>
                    {active && <p className="meet-muted">{t('calls.answerEndsCurrent')}</p>}
                    <div className="meet-row">
                        <button type="button" className="btn btn-primary meet-join-btn" disabled={step === 'joining'} onClick={join}>
                            <Ic name="phone" />{straightIn ? t('calls.meet.joinNow') : room.live ? t('calls.meet.askToJoin') : t('calls.meet.waitToJoin')}
                        </button>
                        <button type="button" className="btn" onClick={() => copyLink(room.code)}><Ic name="link" />{t('calls.meet.copyLink')}</button>
                    </div>
                    {/* microphone and speaker: open the first time, folded once this browser has joined a meeting */}
                    <details className="meet-checks" open={!joinedBefore()}>
                        <summary>{t('calls.meet.checkDevices')}</summary>
                        <MicCheck />
                        <SpeakerCheck />
                        <DevicePicker />
                    </details>
                </>
            )}
        </section>
    );
}

const JOINED = 'm3d.meet.joinedBefore';
/** Whether this browser has joined a meeting before (the device checks start folded then) */
function joinedBefore() { try { return localStorage.getItem(JOINED) === '1'; } catch { return false; } }
function markJoined() { try { localStorage.setItem(JOINED, '1'); } catch { /* private window */ } }

/** Microphone check before joining: a level bar from the microphone (asked for only when pressed), stopped when leaving */
function MicCheck() {
    const mic = useCalls((x) => x.devices.mic);
    const [level, setLevel] = useState(-1);
    const stop = useRef<() => void>(() => {});
    const starting = useRef(false);
    const gone = useRef(false);
    useEffect(() => { gone.current = false; return () => { gone.current = true; stop.current(); }; }, []);
    const start = async () => {
        if (starting.current) return; // a second click before the browser answers: one microphone stream only
        starting.current = true;
        try {
            // the microphone picked below (or the browser's default)
            const stream = await navigator.mediaDevices.getUserMedia({ audio: mic ? { deviceId: { ideal: mic } } : true });
            if (gone.current) { stream.getTracks().forEach((x) => x.stop()); return; }
            const ctx = new AudioContext();
            const an = ctx.createAnalyser();
            an.fftSize = 512;
            ctx.createMediaStreamSource(stream).connect(an);
            const data = new Uint8Array(an.fftSize);
            let raf = 0;
            const tick = () => {
                an.getByteTimeDomainData(data);
                let peak = 0;
                for (const v of data) peak = Math.max(peak, Math.abs(v - 128));
                setLevel(Math.min(100, Math.round((peak / 128) * 160)));
                raf = requestAnimationFrame(tick);
            };
            tick();
            stop.current = () => { cancelAnimationFrame(raf); stream.getTracks().forEach((x) => x.stop()); void ctx.close(); };
        } catch {
            setLevel(-2);
        } finally {
            starting.current = false;
        }
    };
    // another microphone picked while checking: check that one
    const first = useRef(true);
    // biome-ignore lint/correctness/useExhaustiveDependencies: starts again only when another microphone (mic) is chosen; level and start are read as they are then
    useEffect(() => {
        if (first.current) { first.current = false; return; }
        if (level < 0) return;
        stop.current();
        stop.current = () => {};
        void start();
    }, [mic]);
    // refused or no microphone: the button stays, to try again after allowing it
    if (level < 0) {
        return (
            <div>
                {level === -2 && <p className="ac-state-tag is-bad" role="alert">{t('calls.error.mic')}</p>}
                <button type="button" className="btn" onClick={() => void start()}><Ic name="mic" />{level === -2 ? t('common.tryAgain') : t('calls.meet.checkMic')}</button>
            </div>
        );
    }
    return (
        <div>
            <p className="meet-muted">{t('calls.meet.speakNow')}</p>
            <div className={cx('meet-level')} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={level} aria-label={t('calls.meet.micLevel')}><span style={{ width: `${level}%` }} /></div>
        </div>
    );
}
