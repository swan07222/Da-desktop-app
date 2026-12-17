import { useCallback, useEffect, useRef, useState } from 'react';
import { getJson, post } from '../../core/api';
import { t } from '../../core/i18n';
import { Dialog } from '../../ui/overlay';
import { Face } from './parts';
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
export const roleTag = (p: PersonRow | undefined) => (p ? p.roles.split(/, |、/)[0] || '' : '');

const Notice = ({ text }: { text: string }) => (text ? <p className="ch-notice" role="alert">{text}</p> : null);
function Head({ id, title, onClose }: { id: string; title: string; onClose: () => void }) {
    return <header><b id={id}>{title}</b><button type="button" className="ch-x" aria-label={t('common.close')} onClick={onClose}>✕</button></header>;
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

export function PeopleDialog({ admin, onClose, onPick }: { admin: boolean; onClose: () => void; onPick: (id: string) => void }) {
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
                {failed && <button className="ac-btn" type="button" onClick={load}>{t('chat.dialogs.retryLoadingContacts')}</button>}
                <input ref={input} className="ch-search" type="search" placeholder={label} aria-label={label} value={filter} onChange={(e) => setFilter(e.target.value)} />
                <ul className="ch-people">
                    {data && !groups.length && (data.people.length ? <li className="ch-people-none">{t('chat.dialogs.noOneMatchesThatName')}</li> : (
                        <li className="ch-people-none">
                            <b>{t('chat.dialogs.noOneElseHasAn')}</b>
                            <span>{admin ? t('chat.dialogs.approveJoinRequestsOrAdd') : t('chat.dialogs.colleaguesAppearHereOnceTheir')}</span>
                            {admin && <a className="ac-btn" href="/admin/accounts">{t('chat.dialogs.addPeople')}</a>}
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
                                                <Face id={p.id} initials={p.initials} photo={p.photo} />
                                                <span className="ch-person-text"><b>{p.name}</b><small>{[lead ? t('chat.dialogs.teamLeader') : '', p.roles, p.group].filter(Boolean).join(' · ')}</small></span>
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
                    <button className="ac-btn" type="button" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
                    <button ref={ok} className="ac-btn is-danger" type="submit" disabled={busy} aria-describedby="chatHideHint">{t('chat.dialogs.hideConversation')}</button>
                </footer>
            </form>
        </Dialog>
    );
}
