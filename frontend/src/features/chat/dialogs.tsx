import { useEffect, useRef, useState } from 'react';
import { post } from '../../shared/lib/api';
import { t } from '../../shared/i18n/i18n';
import { confirm, Dialog } from '../../shared/ui/overlay';
import { useMounted } from '../../shared/lib/hooks';
import { path } from '../../shared/lib/path';
import { IconButton } from '../../shared/ui/bits';
import { Face, Notice, PickRow } from './parts';
import { hideConv, loadFailed, leaveGroup, loadList, reason, type Conv } from './store';
import { isFound, usePeopleList } from './people';
import { PersonLine } from './PeopleGroups';

function Head({ id, title, onClose }: { id: string; title: string; onClose: () => void }) {
    return <header><b id={id}>{title}</b><IconButton label={t('common.close')} onClick={onClose} /></header>;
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
    const list = (people?.people || []).filter((p) => !have.includes(p.id) && isFound(p, q));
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
                <Notice text={failed ? loadFailed() : error} />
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
                        <PickRow key={p.id} id={p.id} name={p.name} initials={p.initials} photo={p.photo} online={Boolean(p.online)} picked={picked.includes(p.id)} onPick={() => toggle(p.id)}><PersonLine p={p} /></PickRow>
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

/** A group's members: the owner removes people, anyone invites, renames or leaves. A Help chat is kept by the site: who is in it is only shown */
export function GroupInfoDialog({ conv, me, onClose, onInvite, onLeft }: { conv: Conv; me: string; onClose: () => void; onInvite: () => void; onLeft: () => void }) {
    const [name, setName] = useState(conv.title);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const owner = conv.owner === me;
    const alive = useMounted();
    async function act(run: () => Promise<unknown>, after?: () => void) {
        if (busy) return;
        setBusy(true);
        setError('');
        try {
            await run();
            await loadList().catch(() => {});
            after?.();
        } catch (err) {
            if (alive()) setError(reason(err));
        }
        if (alive()) setBusy(false);
    }
    // taking someone out, or leaving: asked first (one click must not do it)
    const removeMember = async (m: { id: string; name: string }) => {
        if (await confirm(t('chat.dialogs.removeMemberQ', { name: m.name || '?' }), { ok: t('chat.dialogs.remove'), danger: true })) void act(() => post(path`/chat/api/c/${conv.id}/members/${m.id}/remove`));
    };
    const leave = async () => {
        if (await confirm(t('chat.dialogs.leaveGroupQ', { title: conv.title }), { ok: t('chat.dialogs.leaveGroup'), danger: true })) void act(() => leaveGroup(conv.id), onLeft);
    };
    return (
        <Dialog className="ch-dlg" labelledBy="chatInfoTitle" onClose={onClose}>
            <div className="ch-dlg-box">
                <Head id="chatInfoTitle" title={t('chat.dialogs.groupInfo')} onClose={onClose} />
                <Notice text={error} />
                {!conv.help && <form className="ch-rename" onSubmit={(e) => { e.preventDefault(); if (name.trim() && name.trim() !== conv.title) void act(() => post(path`/chat/api/c/${conv.id}/rename`, JSON.stringify({ name: name.trim() }), json)); }}>
                    <input type="text" maxLength={60} value={name} aria-label={t('chat.dialogs.groupName')} onChange={(e) => setName(e.target.value)} />
                    <button className="btn" type="submit" disabled={busy || !name.trim() || name.trim() === conv.title}>{t('chat.dialogs.rename')}</button>
                </form>}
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
                {!conv.help && <footer className="ch-pick-foot">
                    <button className="btn btn-danger" type="button" disabled={busy} onClick={() => void leave()}>{t('chat.dialogs.leaveGroup')}</button>
                    <button className="btn btn-primary" type="button" onClick={onInvite}>{t('chat.dialogs.invitePeople')}</button>
                </footer>}
            </div>
        </Dialog>
    );
}
