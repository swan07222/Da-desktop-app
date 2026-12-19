import { useCallback, useEffect, useRef, useState } from 'react';
import { getJson, post } from '../../shared/lib/api';
import { t } from '../../shared/i18n/i18n';
import { confirm, Dialog } from '../../shared/ui/overlay';
import { useMounted } from '../../shared/lib/hooks';
import { path } from '../../shared/lib/path';
import { Ic, IconButton } from '../../shared/ui/bits';
import { Face, presence } from './parts';
import { hideConv, loadFailed, loadList, reason, type Conv } from './store';

export type PersonRow = {
    id: string; name: string; initials: string; photo: string; roles: string; group: string; online?: boolean; lastSeen?: string | null;
    groups: { key: string; kind: 'team' | 'org' | 'staff' | 'client'; name: string; lead?: boolean }[];
};
export type Directory = { people: PersonRow[]; ownTeam: string };
type Group = { key: string; name: string; rank: number; people: { p: PersonRow; lead: boolean }[] };

let directory: Directory | null = null;
let asking: Promise<Directory> | null = null;
const told = new Set<(d: Directory) => void>();
async function loadPeople() {
    if (directory) return directory;
    asking ??= getJson<Directory>('/chat/api/people').finally(() => { asking = null; });
    directory = await asking;
    told.forEach((f) => f(directory!));
    return directory;
}
/** The names are in the language of the page: asked for again after a change. */
export const forgetPeople = () => { directory = null; };
/** The same with how loading went, for lists that must say so (and offer to try again) rather than stay blank or "Loading" */
export function usePeopleList() {
    const [d, setD] = useState<Directory | null>(directory);
    const [failed, setFailed] = useState(false);
    const retry = useCallback(() => {
        setFailed(false);
        loadPeople().then(setD, () => setFailed(true));
    }, []);
    useEffect(() => {
        told.add(setD);
        retry();
        return () => { told.delete(setD); };
    }, [retry]);
    return { people: d, failed: failed && !d, retry };
}
/** Everyone this person may message (for the list's sections and role tags); null until loaded or when it failed */
export const usePeople = () => usePeopleList().people;
/** The first role of a person, short, for the tag next to the name */
export const roleTag = (p: PersonRow | undefined) => (p ? roleText(p.roles).split(/, |、/)[0] || '' : '');
/** The site's roles; "Tasker · online/offline" (how the tasker works) is only "Tasker" here, so it is not read as being online */
export const roleText = (roles: string) => roles.replace(/Tasker · (?:online|offline)/g, 'Tasker').replace(/作业员（(?:在线|离线工具|离线)）/g, '作业员');
/** The line under a person's name: online now (green) or last seen, then their role and team */
function PersonLine({ p, lead }: { p: PersonRow; lead?: boolean }) {
    const seen = presence(p.online, p.lastSeen);
    const rest = [lead ? t('chat.dialogs.teamLeader') : '', roleText(p.roles), p.group].filter(Boolean).join(' · ');
    return <small>{seen && <span className={p.online ? 'ch-online' : undefined}>{seen}</span>}{seen && rest ? ' · ' : ''}{rest}</small>;
}

const Notice = ({ text }: { text: string }) => (text ? <p className="ch-notice" role="alert">{text}</p> : null);
function Head({ id, title, onClose }: { id: string; title: string; onClose: () => void }) {
    return <header><b id={id}>{title}</b><IconButton label={t('common.close')} onClick={onClose} /></header>;
}

/** Team → members (leader first). The own team comes first, then other teams, groups, staff, clients. */
function groupsOf(d: Directory, q: string) {
    const rank = { team: 1, org: 2, staff: 3, client: 4 };
    const map = new Map<string, Group>();
    for (const p of d.people) {
        for (const g of p.groups) {
            const name = g.name || (g.kind === 'client' ? t('chat.dialogs.clients') : g.kind === 'staff' ? t('chat.dialogs.staff') : t('chat.dialogs.otherTaskers'));
            if (q && !p.name.toLowerCase().includes(q) && !name.toLowerCase().includes(q)) continue;
            if (!map.has(g.key)) map.set(g.key, { key: g.key, name, rank: g.key === d.ownTeam ? 0 : rank[g.kind], people: [] });
            map.get(g.key)!.people.push({ p, lead: Boolean(g.lead) });
        }
    }
    const list = [...map.values()];
    for (const g of list) g.people.sort((a, b) => Number(b.lead) - Number(a.lead) || a.p.name.localeCompare(b.p.name));
    return list.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
}

export function PeopleDialog({ admin, onClose, onPick, onGroup }: { admin: boolean; onClose: () => void; onPick: (id: string) => void; onGroup?: () => void }) {
    const [data, setData] = useState<Directory | null>(null);
    const [error, setError] = useState('');
    const [failed, setFailed] = useState(false);
    const [filter, setFilter] = useState('');
    const [open, setOpen] = useState<Record<string, boolean>>({});
    const [busy, setBusy] = useState('');
    const input = useRef<HTMLInputElement>(null);

    function load() {
        setFailed(false);
        setError('');
        loadPeople().then(setData, () => { setError(loadFailed()); setFailed(true); });
    }
    // biome-ignore lint/correctness/useExhaustiveDependencies: focuses and loads once when the dialog opens
    useEffect(() => { input.current?.focus(); load(); }, []);

    async function choose(id: string) {
        if (busy) return;
        setBusy(id);
        setError('');
        try {
            const d = await post<{ id: string }>('/chat/api/direct', JSON.stringify({ with: id }), { headers: { 'content-type': 'application/json' } });
            onPick(d.id);
            void loadList().catch(() => {});
        } catch (err) {
            setError(reason(err));
            setBusy('');
        }
    }

    const q = filter.trim().toLowerCase();
    const groups = data ? groupsOf(data, q) : [];
    const fixed = Boolean(q) || groups.length === 1;
    const label = t('chat.dialogs.searchTeamsOrNames');
    return (
        <Dialog className="ch-dlg" labelledBy="chatPeopleTitle" onClose={onClose}>
            <div className="ch-dlg-box">
                <Head id="chatPeopleTitle" title={t('chat.dialogs.newMessage')} onClose={onClose} />
                <Notice text={error} />
                {failed && <button className="btn" type="button" onClick={load}>{t('chat.dialogs.retryLoadingContacts')}</button>}
                {onGroup && <button type="button" className="btn ch-newgroup" onClick={onGroup}><Ic name="plus" />{t('chat.dialogs.newGroup')}</button>}
                <input ref={input} className="ch-search" type="search" placeholder={label} aria-label={label} value={filter} onChange={(e) => setFilter(e.target.value)} />
                <ul className="ch-people">
                    {data && !groups.length && (data.people.length ? <li className="ch-people-none">{t('chat.dialogs.noOneMatchesThatName')}</li> : (
                        <li className="ch-people-none">
                            <b>{t('chat.dialogs.noOneElseHasAn')}</b>
                            <span>{admin ? t('chat.dialogs.approveJoinRequestsOrAdd') : t('chat.dialogs.colleaguesAppearHereOnceTheir')}</span>
                            {admin && <a className="btn" href="/admin/accounts">{t('chat.dialogs.addPeople')}</a>}
                        </li>
                    ))}
                    {groups.map((g, i) => {
                        const on = fixed || Boolean(open[g.key]);
                        return (
                            <li className="ch-team" key={g.key}>
                                <button type="button" className="ch-team-head" aria-expanded={on} aria-controls={`chatGroup${i}`} disabled={fixed} onClick={() => setOpen({ ...open, [g.key]: !on })}>
                                    <span className="ch-team-mark" /><b>{g.name}</b><small>{g.people.length}</small>
                                </button>
                                <ul className="ch-team-people" id={`chatGroup${i}`} hidden={!on}>
                                    {on && g.people.map(({ p, lead }) => (
                                        <li key={p.id}>
                                            <button type="button" className="ch-person" disabled={busy === p.id} onClick={() => void choose(p.id)}>
                                                <Face id={p.id} initials={p.initials} photo={p.photo} online={Boolean(p.online)} />
                                                <span className="ch-person-text"><b>{p.name}</b><PersonLine p={p} lead={lead} /></span>
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            </li>
                        );
                    })}
                </ul>
            </div>
        </Dialog>
    );
}

export function HideDialog({ conv, onClose, onDone }: { conv: Conv; onClose: () => void; onDone: () => void }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const ok = useRef<HTMLButtonElement>(null);
    useEffect(() => { if (error && !busy) ok.current?.focus(); }, [error, busy]);
    async function hide(e: React.FormEvent) {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        setError('');
        try {
            await hideConv(conv.id);
            onDone();
        } catch {
            setError(t('chat.dialogs.couldNotHide'));
            setBusy(false);
        }
    }
    return (
        <Dialog className="ch-dlg" labelledBy="chatHideTitle" onClose={() => { if (!busy) onClose(); }}>
            <form className="ch-dlg-box" onSubmit={hide}>
                <header><b id="chatHideTitle">{t('chat.dialogs.hideConversationQ')}</b></header>
                <p className="ch-clear-title">{conv.title}</p>
                <p className="ch-clear-hint" id="chatHideHint">{t('chat.dialogs.hideHint')}</p>
                <Notice text={error} />
                <footer className="ch-clear-actions">
                    <button className="btn" type="button" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
                    <button ref={ok} className="btn btn-danger" type="submit" disabled={busy} aria-describedby="chatHideHint">{t('chat.dialogs.hideConversation')}</button>
                </footer>
            </form>
        </Dialog>
    );
}

const json = { headers: { 'content-type': 'application/json' } };

/** Pick people for a group: a new one (with its name), or more for one that exists (`convId`; `have` are already in it) */
export function GroupDialog({ convId, have = [], onClose, onDone }: { convId?: string; have?: string[]; onClose: () => void; onDone: (id: string) => void }) {
    const { people, failed, retry } = usePeopleList();
    const [name, setName] = useState('');
    const [filter, setFilter] = useState('');
    const [picked, setPicked] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const first = useRef<HTMLInputElement>(null);
    useEffect(() => { first.current?.focus(); }, []);
    const q = filter.trim().toLowerCase();
    const list = (people?.people || []).filter((p) => !have.includes(p.id) && (!q || p.name.toLowerCase().includes(q) || p.group.toLowerCase().includes(q)));
    const need = convId ? 1 : 2;
    const ready = picked.length >= need && (convId || name.trim());
    const toggle = (id: string) => setPicked((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]));
    async function submit(e: React.FormEvent) {
        e.preventDefault();
        if (busy || !ready) return;
        setBusy(true);
        setError('');
        try {
            if (convId) {
                await post(path`/chat/api/c/${convId}/members`, JSON.stringify({ members: picked }), json);
                onDone(convId);
            } else {
                const d = await post<{ id: string }>('/chat/api/groups', JSON.stringify({ name: name.trim(), members: picked }), json);
                onDone(d.id);
            }
            void loadList().catch(() => {});
        } catch (err) {
            setError(reason(err));
            setBusy(false);
        }
    }
    const title = convId ? t('chat.dialogs.inviteToGroup') : t('chat.dialogs.newGroup');
    return (
        <Dialog className="ch-dlg" labelledBy="chatGroupTitle" onClose={onClose}>
            <form className="ch-dlg-box" onSubmit={submit}>
                <Head id="chatGroupTitle" title={title} onClose={onClose} />
                <Notice text={error} />
                {!convId && (
                    <label>{t('chat.dialogs.groupName')}
                        <input ref={first} type="text" maxLength={60} value={name} placeholder={t('chat.dialogs.groupNameHint')} onChange={(e) => setName(e.target.value)} />
                    </label>
                )}
                {failed && <button className="btn" type="button" onClick={retry}>{t('chat.dialogs.retryLoadingContacts')}</button>}
                <input ref={convId ? first : undefined} className="ch-search" type="search" placeholder={t('chat.dialogs.searchTeamsOrNames')} aria-label={t('chat.dialogs.searchTeamsOrNames')} value={filter} onChange={(e) => setFilter(e.target.value)} />
                <ul className="ch-people ch-pick">
                    {people && !list.length && <li className="ch-people-none">{t('chat.dialogs.noOneMatchesThatName')}</li>}
                    {list.map((p) => (
                        <li key={p.id}>
                            <label className="ch-person ch-pick-row">
                                <input type="checkbox" checked={picked.includes(p.id)} onChange={() => toggle(p.id)} />
                                <Face id={p.id} initials={p.initials} photo={p.photo} online={Boolean(p.online)} />
                                <span className="ch-person-text"><b>{p.name}</b><PersonLine p={p} /></span>
                            </label>
                        </li>
                    ))}
                </ul>
                <footer className="ch-pick-foot">
                    <small>{t('chat.dialogs.pickedCount', { n: picked.length })}</small>
                    <button className="btn btn-primary" type="submit" disabled={busy || !ready}>{convId ? t('chat.dialogs.invite') : t('chat.dialogs.createGroup')}</button>
                </footer>
            </form>
        </Dialog>
    );
}

/** A group's members: the owner removes people, anyone invites, renames or leaves */
export function GroupInfoDialog({ conv, me, onClose, onInvite, onLeft }: { conv: Conv; me: string; onClose: () => void; onInvite: () => void; onLeft: () => void }) {
    const [name, setName] = useState(conv.title);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const owner = conv.owner === me;
    const alive = useMounted();
    async function act(to: string, body: unknown, after?: () => void) {
        if (busy) return;
        setBusy(true);
        setError('');
        try {
            await post(to, body === undefined ? undefined : JSON.stringify(body), body === undefined ? undefined : json);
            await loadList().catch(() => {});
            after?.();
        } catch (err) {
            if (alive()) setError(reason(err));
        }
        if (alive()) setBusy(false);
    }
    // taking someone out, or leaving: asked first (one click must not do it)
    const removeMember = async (m: { id: string; name: string }) => {
        if (await confirm(t('chat.dialogs.removeMemberQ', { name: m.name || '?' }), { ok: t('chat.dialogs.remove'), danger: true })) void act(path`/chat/api/c/${conv.id}/members/${m.id}/remove`, undefined);
    };
    const leave = async () => {
        if (await confirm(t('chat.dialogs.leaveGroupQ', { title: conv.title }), { ok: t('chat.dialogs.leaveGroup'), danger: true })) void act(path`/chat/api/c/${conv.id}/leave`, undefined, onLeft);
    };
    return (
        <Dialog className="ch-dlg" labelledBy="chatInfoTitle" onClose={onClose}>
            <div className="ch-dlg-box">
                <Head id="chatInfoTitle" title={t('chat.dialogs.groupInfo')} onClose={onClose} />
                <Notice text={error} />
                <form className="ch-rename" onSubmit={(e) => { e.preventDefault(); if (name.trim() && name.trim() !== conv.title) void act(path`/chat/api/c/${conv.id}/rename`, { name: name.trim() }); }}>
                    <input type="text" maxLength={60} value={name} aria-label={t('chat.dialogs.groupName')} onChange={(e) => setName(e.target.value)} />
                    <button className="btn" type="submit" disabled={busy || !name.trim() || name.trim() === conv.title}>{t('chat.dialogs.rename')}</button>
                </form>
                <b className="ch-info-count">{t('chat.dialogs.membersCount', { n: conv.members.length })}</b>
                <ul className="ch-people ch-pick">
                    {conv.members.map((m) => (
                        <li key={m.id} className="ch-person ch-pick-row">
                            <Face id={m.id} initials={(m.name || '?').slice(0, 1).toUpperCase()} photo={m.photo} online={Boolean(m.online)} />
                            <span className="ch-person-text"><b>{m.name}{m.id === me ? ` (${t('chat.dialogs.you')})` : ''}</b>{m.id === conv.owner && <small>{t('chat.dialogs.groupOwner')}</small>}</span>
                            {owner && m.id !== me && (
                                <button type="button" className="btn btn-small" disabled={busy} onClick={() => void removeMember(m)}>{t('chat.dialogs.remove')}</button>
                            )}
                        </li>
                    ))}
                </ul>
                <footer className="ch-pick-foot">
                    <button className="btn btn-danger" type="button" disabled={busy} onClick={() => void leave()}>{t('chat.dialogs.leaveGroup')}</button>
                    <button className="btn btn-primary" type="button" onClick={onInvite}>{t('chat.dialogs.invitePeople')}</button>
                </footer>
            </div>
        </Dialog>
    );
}
