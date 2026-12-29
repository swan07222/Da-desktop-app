// Trial clips: my own trial (download, open in Studio; it is handed in like any shot), and for leaders and admins their
// members: release, withdraw, end.
import { useState, type FormEvent } from 'react';
import { go } from '../../app/router';
import { call } from '../../shared/lib/bridge';
import { errorText } from '../../shared/lib/errorText';
import { getLang } from '../../shared/i18n/i18n';
import { confirm, Modal, toast } from '../../shared/ui/overlay';
import { cx } from '../../shared/ui/bits';
import { account, worksInGroup } from '../session/session';
import { useLoad, act, type MyTrials, type TeamTrials, type Trial } from './api';
import { Card, Page } from './Page';
import { hw } from './words';

const name = (x: { zh: string; en: string }) => (getLang() === 'en' ? x.en : x.zh);
const openTrial = (r: Trial | undefined) => Boolean(r && r.given && (r.status === 'trying' || r.status === 'notStarted'));

export function TrialsPage() {
    const t = hw();
    const mine = useLoad<MyTrials>('/api/v1/trials/mine');
    const team = useLoad<TeamTrials>('/api/v1/trials/team');
    // (not a leader or admin: the site refuses, and there is nothing to show)
    const teamError = team.code === 'denied' ? '' : team.error;
    return (
        <Page title={t.trials} loading={!mine.data} error={mine.error || teamError} retry={() => { void mine.reload(); void team.reload(); }}>
            {mine.data && <MyTrial data={mine.data} />}
            {team.data && <TeamTrial data={team.data} reload={team.reload} />}
        </Page>
    );
}

function MyTrial({ data }: { data: MyTrials }) {
    const t = hw();
    const a = account();
    const [busy, setBusy] = useState('');
    const run = async (id: string, fn: () => Promise<unknown>) => {
        setBusy(id);
        try { await fn(); } catch (e) { toast.error(errorText(e)); }
        setBusy('');
    };
    return (
        <Card title={t.myTrials}>
            {!data.trials.length && <p className="dk-empty">{t.noTrials}</p>}
            {data.needed.map((n) => <p key={n.level} className="dk-note">{t.needed}: {name(n)}. {t.askLeader}{n.note && ` ${n.note}`}</p>)}
            {data.trials.map((r) => (
                <div key={r.level}>
                    <h3>{name(r)} <span className={cx('br-pill', r.status === 'passed' ? 'is-selected' : 'is-open')}>{t.status[r.status] || r.status}</span> <small>{t.progress(r.approved, r.pass)}</small></h3>
                    {r.note && <p className="dk-note hb-pre">{r.note}</p>}
                    {r.reason && <p className="dk-note is-error">{r.reason}</p>}
                    <ul className="hb-rows">
                        {(r.clips ?? []).map((c) => (
                            <li key={c.id}>
                                <span><b>{c.code}</b><small>{t.clipState[c.state] || c.state}{c.note && ` · ${c.note}`}</small></span>
                                {a?.orgId && c.state !== 'approved' && (
                                    <span className="dk-actions">
                                        <button type="button" className="btn btn-small btn-primary" disabled={busy === c.id} onClick={() => void run(c.id, async () => { await call('work.toStudio', c.id, '', c.code, {}); toast(t.openedStudio); })}>{t.openStudio}</button>
                                        <button type="button" className="btn btn-small" disabled={busy === c.id} onClick={() => void run(c.id, () => call('work.download', c.id, `${c.code}.zip`))}>{t.downloadZip}</button>
                                        {worksInGroup(a) && <button type="button" className="btn btn-small" onClick={() => void go(`/${encodeURIComponent(a.orgId)}/work?open=${encodeURIComponent(c.id)}`)}>{t.goTasks}</button>}
                                    </span>
                                )}
                            </li>
                        ))}
                    </ul>
                </div>
            ))}
        </Card>
    );
}

function TeamTrial({ data, reload }: { data: TeamTrials; reload: () => Promise<void> }) {
    const t = hw();
    const [busy, setBusy] = useState('');
    const [ending, setEnding] = useState<{ person: string; level: string; name: string } | null>(null);
    const [reason, setReason] = useState('');
    const run = async (key: string, how: 'release' | 'withdraw' | 'end', body: Record<string, unknown>) => {
        setBusy(key);
        await act(`/api/v1/trials/${how}`, body);
        setBusy('');
        await reload();
    };
    const withdraw = async (key: string, person: string, level: string, who: string) => {
        if (await confirm(t.withdrawQ(who), { ok: t.withdraw })) await run(key, 'withdraw', { person, level });
    };
    const end = async (e: FormEvent) => {
        e.preventDefault();
        if (!ending) return;
        const { person, level } = ending;
        setEnding(null);
        await run(`${person}:${level}`, 'end', { person, level, reason: reason.trim() });
    };
    return (
        <Card title={t.teamTrials}>
            {!data.levels.length && <p className="dk-empty">{t.noClips}</p>}
            {!data.members.length && <p className="dk-empty">{t.noMembers}</p>}
            {data.levels.length > 0 && (
                <ul className="hb-rows">
                    {data.members.flatMap((m) => data.levels.map((level) => {
                        const r = m.trials.find((x) => x.level === level.level);
                        const key = `${m.id}:${level.level}`;
                        const status = r && r.status !== 'withdrawn' ? r.status : 'none';
                        const free = !r || !['passed', 'failed'].includes(r.status) && !openTrial(r);
                        return (
                            <li key={key}>
                                <span><b>{m.name}</b> · {m.team}<small>{name(level)} · {t.status[status] || status}{status !== 'none' && r ? ` · ${t.progress(r.approved, r.pass)}` : ''}</small></span>
                                <span className="dk-actions">
                                    {free && <button type="button" className="btn btn-small btn-primary" disabled={busy === key} onClick={() => void run(key, 'release', { person: m.id, level: level.level })}>{t.releaseTrial}</button>}
                                    {openTrial(r) && <>
                                        <button type="button" className="btn btn-small" disabled={busy === key} onClick={() => void withdraw(key, m.id, level.level, m.name)}>{t.withdraw}</button>
                                        <button type="button" className="btn btn-small" disabled={busy === key} onClick={() => { setReason(''); setEnding({ person: m.id, level: level.level, name: m.name }); }}>{t.end}</button>
                                    </>}
                                </span>
                            </li>
                        );
                    }))}
                </ul>
            )}
            {ending && (
                <Modal title={t.endQ(ending.name)} onClose={() => setEnding(null)}>
                    <form className="hb-fields" onSubmit={(e) => void end(e)}>
                        <input type="text" value={reason} maxLength={500} placeholder={t.reason} aria-label={t.reason} autoFocus onChange={(e) => setReason(e.target.value)} />
                        <button type="submit" className="btn btn-primary">{t.end}</button>
                    </form>
                </Modal>
            )}
        </Card>
    );
}
