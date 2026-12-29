// Teams: what waits (join requests, invitations), my own team and requests, finding a team, and the teams I manage.
import { useState, type FormEvent } from 'react';
import { getJson, post } from '../../shared/lib/api';
import { confirm, toast } from '../../shared/ui/overlay';
import { cx } from '../../shared/ui/bits';
import { useLoad, act, why, lookAtWaiting, refusal, type Mine, type Found, type JoinRequest, type TeamDetail, type Done } from './api';
import { Card, Page } from './Page';
import { hw } from './words';

const enc = encodeURIComponent;

export function TeamsPage() {
    const t = hw();
    const mine = useLoad<Mine & Done>('/api/v1/teams/mine');
    const requests = useLoad<{ requests: (JoinRequest & { name: string })[] }>('/api/v1/teams/requests');
    const [busy, setBusy] = useState('');
    const changed = () => { void mine.reload(); void requests.reload(); void lookAtWaiting(); };
    const run = async (key: string, url: string, body?: Record<string, unknown>) => {
        setBusy(key);
        const r = await act(url, body);
        setBusy('');
        changed();
        return r;
    };
    const d = mine.data;
    const list = requests.data?.requests ?? [];
    return (
        <Page title={t.teams} loading={!d} error={mine.error} retry={() => void mine.reload()}>
            {d && <>
                {(d.manages.length > 0 || d.admin) && (
                    <Card title={<>{t.requests} {list.length > 0 && <small>{t.pendingCount(list.length)}</small>}</>}>
                        {!list.length && <p className="dk-empty">{t.noRequests}</p>}
                        <ul className="hb-rows">
                            {list.map((r) => (
                                <li key={r.id}>
                                    <span><b>{r.name}</b> · {r.team}{r.note && <small>{r.note}</small>}</span>
                                    <span className="dk-actions">
                                        <button type="button" className="btn btn-small btn-primary" disabled={busy === r.id} onClick={() => void run(r.id, `/api/v1/teams/${enc(r.teamId)}/requests/${enc(r.id)}/accept`)}>{t.accept}</button>
                                        <button type="button" className="btn btn-small" disabled={busy === r.id} onClick={() => void run(r.id, `/api/v1/teams/${enc(r.teamId)}/requests/${enc(r.id)}/decline`)}>{t.decline}</button>
                                    </span>
                                </li>
                            ))}
                        </ul>
                    </Card>
                )}
                {d.invites.length > 0 && (
                    <Card title={t.invites}>
                        <ul className="hb-rows">
                            {d.invites.map((i) => (
                                <li key={i.teamId}>
                                    <span><b>{i.team}</b><small>{t.invitedBy(i.by)}</small></span>
                                    <span className="dk-actions">
                                        <button type="button" className="btn btn-small btn-primary" disabled={busy === i.teamId} onClick={() => void run(i.teamId, `/api/v1/teams/invites/${enc(i.teamId)}/accept`)}>{t.accept}</button>
                                        <button type="button" className="btn btn-small" disabled={busy === i.teamId} onClick={() => void run(i.teamId, `/api/v1/teams/invites/${enc(i.teamId)}/decline`)}>{t.decline}</button>
                                    </span>
                                </li>
                            ))}
                        </ul>
                    </Card>
                )}
                <Card title={t.myTeam}>
                    {d.team ? <p><b>{d.team.name}</b> · {t.leader}: {d.team.leader}{d.team.parent && ` · ${t.under(d.team.parent)}`}</p> : <p className="dk-empty">{t.noTeam}</p>}
                    {d.requests.length > 0 && <>
                        <h3>{t.myRequests}</h3>
                        <ul className="hb-rows">
                            {d.requests.map((r) => (
                                <li key={r.id}>
                                    <span><b>{r.team}</b><small>{t.waitingAnswer}</small></span>
                                    <button type="button" className="btn btn-small" disabled={busy === r.id} onClick={() => void run(r.id, `/api/v1/teams/${enc(r.teamId)}/requests/${enc(r.id)}/cancel`)}>{t.cancelRequest}</button>
                                </li>
                            ))}
                        </ul>
                    </>}
                </Card>
                {d.canJoin && <FindTeam onAsked={changed} />}
                {d.manages.length > 0 && (
                    <Card title={t.manage}>
                        <ul className="hb-rows hb-manage">
                            {d.manages.map((team) => <Managed key={team.id} id={team.id} name={team.name} onChanged={changed} />)}
                        </ul>
                    </Card>
                )}
            </>}
        </Page>
    );
}

function FindTeam({ onAsked }: { onAsked: () => void }) {
    const t = hw();
    const [q, setQ] = useState('');
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState('');
    const found = useLoad<{ teams: Found[] }>(`/api/v1/teams?q=${enc(q.trim())}`);
    const ask = async (id: string) => {
        setBusy(id);
        const r = await act(`/api/v1/teams/${enc(id)}/requests`, { note: note.trim() });
        setBusy('');
        if (r) setNote('');
        void found.reload();
        onAsked();
    };
    return (
        <Card title={t.findTeam}>
            <div className="hb-fields">
                <input type="search" value={q} maxLength={60} placeholder={t.searchTeams} aria-label={t.searchTeams} onChange={(e) => setQ(e.target.value)} />
                <input type="text" value={note} maxLength={300} placeholder={t.note} aria-label={t.note} onChange={(e) => setNote(e.target.value)} />
            </div>
            {found.error && <p className="dk-note is-error" role="alert">{found.error}</p>}
            {found.data && !found.data.teams.length && <p className="dk-empty">{t.noTeams}</p>}
            <ul className="hb-rows">
                {(found.data?.teams ?? []).map((x) => (
                    <li key={x.id}>
                        <span><b>{x.name}</b><small>{t.leader}: {x.leader} · {t.members(x.members)}{x.parent && ` · ${t.under(x.parent)}`}</small></span>
                        <button type="button" className="btn btn-small" disabled={x.requested || busy === x.id} onClick={() => void ask(x.id)}>{x.requested ? t.asked : t.askJoin}</button>
                    </li>
                ))}
            </ul>
        </Card>
    );
}

function Managed({ id, name, onChanged }: { id: string; name: string; onChanged: () => void }) {
    const t = hw();
    const [open, setOpen] = useState(false);
    return (
        <li className={cx(open && 'is-open')}>
            <span><b>{name}</b></span>
            <button type="button" className="btn btn-small" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t.closeTeam : t.openTeam}</button>
            {open && <Team id={id} onChanged={onChanged} />}
        </li>
    );
}

/** Give back the claims of one member (also a sub-team's leader): the shots are listed first */
async function releaseClaims(teamId: string, memberId: string) {
    const t = hw();
    const base = `/api/v1/teams/${enc(teamId)}/members/${enc(memberId)}`;
    try {
        const { claims } = await getJson<{ claims: { id: string; code: string; uploading: boolean }[] }>(`${base}/claims`);
        const free = claims.filter((c) => !c.uploading);
        if (!free.length) { toast(t.nothingClaimed); return false; }
        if (!(await confirm(t.releaseQ(free.map((c) => c.code).join('\n')), { ok: t.release }))) return false;
        return Boolean(await act(`${base}/release`, { chosen: 1, tasks: free.map((c) => c.id).join(',') }));
    } catch (e) {
        toast.error(why(e));
        return false;
    }
}

/** Take a member out; an upload of theirs that is running is dropped only after a second yes */
export async function removeMember(teamId: string, memberId: string, name: string) {
    const t = hw();
    if (!(await confirm(t.removeQ(name), { ok: t.remove, danger: true }))) return false;
    const url = `/api/v1/teams/${enc(teamId)}/members/${enc(memberId)}/remove`;
    try {
        toast((await post<Done>(url)).message || '');
        return true;
    } catch (e) {
        if (refusal(e) !== 'uploading') { toast.error(why(e)); return false; }
        if (!(await confirm(t.dropUploadQ, { ok: t.remove, danger: true }))) return false;
        return Boolean(await act(url, { discard: 1 }));
    }
}

function Team({ id, onChanged }: { id: string; onChanged: () => void }) {
    const t = hw();
    const detail = useLoad<TeamDetail>(`/api/v1/teams/${enc(id)}`);
    const [who, setWho] = useState('');
    const [busy, setBusy] = useState(false);
    const base = `/api/v1/teams/${enc(id)}`;
    const after = () => { void detail.reload(); onChanged(); };
    const run = async (fn: () => Promise<unknown>) => {
        setBusy(true);
        try { await fn(); } finally { setBusy(false); after(); }
    };
    const invite = async (e: FormEvent) => {
        e.preventDefault();
        if (!who.trim() || busy) return;
        await run(async () => { if (await act(`${base}/invites`, { account: who.trim() })) setWho(''); });
    };
    const d = detail.data;
    if (!d) return <div className="hb-team">{detail.error ? <p className="dk-note is-error" role="alert">{detail.error}</p> : <p className="dk-empty">{t.loading}</p>}</div>;
    return (
        <div className="hb-team">
            <ul className="hb-rows">
                {d.members.map((m) => (
                    <li key={m.id}>
                        <span><b>{m.name}</b><small>{[m.lead && t.leader, m.co && t.coLeader, m.reviewer && t.reviewer].filter(Boolean).join(' · ')}</small></span>
                        {m.canManage && !m.lead && (
                            <span className="dk-actions">
                                <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run(() => act(`${base}/members/${enc(m.id)}/reviewer`, { on: m.reviewer ? '0' : '1' }))}>{m.reviewer ? t.unmakeReviewer : t.makeReviewer}</button>
                                <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run(() => releaseClaims(id, m.id))}>{t.release}</button>
                                <button type="button" className="btn btn-small btn-danger" disabled={busy} onClick={() => void run(() => removeMember(id, m.id, m.name))}>{t.remove}</button>
                            </span>
                        )}
                    </li>
                ))}
            </ul>
            <form className="hb-fields" onSubmit={(e) => void invite(e)}>
                <input type="text" value={who} maxLength={254} placeholder={t.inviteByName} aria-label={t.inviteByName} onChange={(e) => setWho(e.target.value)} />
                <button type="submit" className="btn btn-primary" disabled={busy || !who.trim()}>{t.invite}</button>
            </form>
            {d.invites.length > 0 && <>
                <h3>{t.pendingInvites}</h3>
                <ul className="hb-rows">
                    {d.invites.map((i) => (
                        <li key={i.key}>
                            <span><b>{i.account}</b></span>
                            <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run(() => act(`${base}/invites/${enc(i.key)}/cancel`))}>{t.takeBack}</button>
                        </li>
                    ))}
                </ul>
            </>}
            {d.subTeams.length > 0 && <>
                <h3>{t.subTeams}</h3>
                <ul className="hb-rows">
                    {d.subTeams.map((s) => (
                        <li key={s.id}>
                            <span><b>{s.name}</b><small>{t.leader}: {s.leader || '—'} · {t.members(s.members)}</small></span>
                            {s.canReleaseLeader && <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run(() => releaseClaims(s.id, s.leaderId))}>{t.release}</button>}
                        </li>
                    ))}
                </ul>
            </>}
        </div>
    );
}
