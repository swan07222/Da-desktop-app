// Team now (/desk/team): for team leaders and admins, each tasker working in Ybtianke Studio right now: the shot, the step,
// whether a check runs, the last check's score and outcome, how long they have been idle (a duration, not a fault), and when
// they last reported. Sorted by who needs a look first (a failed check, long idle, a check running); who closed Studio is last. Live over the 'now'
// event; without the live connection it is asked again every 30 s, and the time of the last update is shown. Each person:
// details (open the row), a message, a call, and their shot in Studio (Review / Fix). The list exports as CSV.
import { Fragment, useEffect, useMemo, useState } from 'react';
import { fmtAgo } from '../../shared/lib/format';
import { saveText } from '../../shared/lib/saveText';
import { useConnected, usePoll } from '../../shared/lib/live';
import { go } from '../../app/router';
import { EmptyState, Loading } from '../../shared/ui/ScreenState';
import { Shell } from '../shell/Shell';
import { calls, useCalls } from '../calls/callStore';
import { okToSwitch } from '../calls/switchCall';
import { cx, Ic } from '../../shared/ui/bits';
import { toast } from '../../shared/ui/overlay';
import { showError, StudioButton } from '../studio/StudioButtons';
import { TeamDay } from './TeamDay';
import { usePeopleList } from '../chat/people';
import { directChat } from '../chat/directChat';
import { attention, loadTeamNow, useTeamNow, type Tasker } from './teamNow';
import { account } from '../session/session';
import { w } from '../../shared/i18n/words';
import { t as tr } from '../../shared/i18n/i18n';

async function chatWith(id: string) {
    try { void go(`/chat/c/${encodeURIComponent(await directChat(id))}`); } catch (e) { showError(e); }
}
/** A call in the direct conversation with that person; in another call: asked first, as calling ends it */
async function callWith(id: string) {
    try {
        const conv = await directChat(id);
        const store = calls().get();
        // in a call with them already: only its conversation is shown
        const same = store.calls.some((c) => c.id === store.active?.id && c.conversationId === conv);
        if (!same) {
            if (!(await okToSwitch())) return;
            await calls().start(conv);
        }
        void go(`/chat/c/${encodeURIComponent(conv)}`);
    } catch (e) { showError(e); }
}

/** 14:05, on this PC's clock */
const hhmm = (v: number | string) => new Date(v).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const mins = (ms: number) => Math.max(0, Math.round(ms / 60_000));
function idleFor(x: Tasker, now: number) {
    if (!x.studioOpen || x.active || !x.at) return '';
    const m = mins(now - new Date(x.at).getTime());
    return m < 60 ? w().idleMin(m) : w().idleHours(Math.floor(m / 60), m % 60);
}

/** The step a tasker is at; closed Studio: that, whatever step it was */
const stepOf = (x: Tasker) => { const t = w(); return x.studioOpen ? t.teamSteps[x.step] || t.teamSteps[''] : t.studioClosed; };

function State({ x, now }: { x: Tasker; now: number }) {
    const t = w();
    if (!x.studioOpen) return <span className="dk-chip">{t.studioClosed}</span>;
    if (x.checking) return <span className="dk-chip is-warn">{t.checkingNow}</span>;
    if (!x.active) return <span className="dk-chip is-idle">{idleFor(x, now) || t.idle}</span>;
    return <span className="dk-chip is-ok">{stepOf(x)}</span>;
}

function Score({ x }: { x: Tasker }) {
    const t = w();
    if (x.score === null && !x.outcome) return <span className="dk-muted">—</span>;
    return (
        <span className={cx('dk-score', x.studioOpen && x.outcome === 'passed' && 'is-ok', x.studioOpen && x.outcome === 'problems' && 'is-bad')}>
            {x.score !== null ? x.score.toFixed(2) : ''}{x.outcome ? ` · ${t.outcomes[x.outcome] || x.outcome}` : ''}
        </span>
    );
}

/** The list as it is shown, as a CSV file (Excel opens it: UTF-8 with a BOM) */
function exportCsv(list: Tasker[], now: number) {
    const t = w();
    const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const head = [t.who, t.shot, t.step, t.checkingNow, t.score, t.idle, t.lastSeen];
    const rows = list.map((x) => [x.name, x.code || x.taskId, stepOf(x), x.checking ? '1' : '', x.score ?? '', idleFor(x, now), x.at]);
    const text = [head, ...rows].map((r) => r.map(q).join(',')).join('\r\n');
    saveText(`team-now-${new Date(now).toISOString().slice(0, 16).replace(/[:T]/g, '-')}.csv`, text, 'text/csv');
    toast(t.exported);
}

export function TeamNow() {
    const t = w();
    const s = useTeamNow();
    const up = useConnected();
    const canCall = useCalls((x) => x.enabled);
    const [now, setNow] = useState(Date.now());
    const [open, setOpen] = useState('');
    useEffect(() => { void loadTeamNow(); }, []);
    // live 'now' changes come from the main process's own list ('team-now', desk/teamNow.ts): applied once, there
    usePoll(loadTeamNow, up ? 120_000 : 30_000);
    // "last seen" and idle times move on by themselves
    usePoll(() => setNow(Date.now()), 15_000);
    const org = account()?.orgId || '';
    const list = useMemo(() => [...s.list].sort((a, b) => attention(a, now) - attention(b, now) || a.name.localeCompare(b.name)), [s.list, now]);
    return (
        <Shell>
            <main id="main" className="dk-main dk-team">
                <header className="dk-head">
                    <div>
                        <h1>{t.teamNow}</h1>
                        <p className="dk-note">{t.teamLead}</p>
                    </div>
                    <div className="dk-actions">
                        <span className={cx('dk-live', up && 'is-on')}>{up ? t.live : t.notLive}</span>
                        {s.loadedAt > 0 && <span className="dk-muted">{t.updatedAt(hhmm(s.loadedAt))}</span>}
                        <button type="button" className="btn" onClick={() => void loadTeamNow()}><Ic name="refresh" />{t.refresh}</button>
                        {list.length > 0 && <button type="button" className="btn" onClick={() => exportCsv(list, now)}><Ic name="download" />CSV</button>}
                    </div>
                </header>
                {s.allowed === false && <p className="dk-empty">{t.teamNotAllowed}</p>}
                {s.error && <p className="dk-banner" role="alert">{t.loadFailed} {s.error}</p>}
                {s.allowed === null && !s.error && <Loading />}
                {s.allowed && !s.error && !list.length && <EmptyState icon="gauge">{t.teamEmpty}</EmptyState>}
                {list.length > 0 && (
                    <table className="dk-shots dk-team-table dk-now">
                        <thead><tr><th>{t.who}</th><th>{t.shot}</th><th>{t.step}</th><th>{t.score}</th><th>{t.lastSeen}</th><th /></tr></thead>
                        <tbody>
                            {list.map((x) => (
                                <Fragment key={x.accountId}>
                                    <tr className={cx(attention(x, now) < 2 && 'is-attention', open === x.accountId && 'is-open')}>
                                        <td>
                                            <button type="button" className="dk-link" aria-expanded={open === x.accountId} onClick={() => setOpen(open === x.accountId ? '' : x.accountId)}>
                                                <b>{x.name}</b>
                                            </button>
                                        </td>
                                        <td>{x.code || x.taskId || '—'}</td>
                                        <td><State x={x} now={now} /></td>
                                        <td><Score x={x} /></td>
                                        <td title={x.at}>{x.at ? fmtAgo(x.at) : ''}</td>
                                        <td className="dk-row-actions">
                                            <button type="button" className="btn" onClick={() => void chatWith(x.accountId)}><Ic name="chat" />{t.chatWith}</button>
                                            {canCall && <button type="button" className="btn" onClick={() => void callWith(x.accountId)}><Ic name="phone" />{t.call}</button>}
                                            {x.taskId && <StudioButton org={org} taskId={x.taskId} code={x.code} mode="review" />}
                                        </td>
                                    </tr>
                                    {open === x.accountId && (
                                        <tr className="dk-team-more">
                                            <td colSpan={6}>
                                                <dl className="dk-facts">
                                                    <dt>{t.shot}</dt><dd>{x.code || '—'}{x.taskId ? ` (${x.taskId})` : ''}</dd>
                                                    <dt>{t.step}</dt><dd>{stepOf(x)}{x.checking ? ` · ${t.checkingNow}` : ''}</dd>
                                                    <dt>{t.score}</dt><dd><Score x={x} /></dd>
                                                    <dt>{t.lastSeen}</dt><dd>{x.at ? `${hhmm(x.at)} · ${fmtAgo(x.at)}` : '—'}</dd>
                                                </dl>
                                                <div className="dk-actions">
                                                    {x.taskId && org && <button type="button" className="btn" onClick={() => void go(`/${encodeURIComponent(org)}/work?open=${encodeURIComponent(x.taskId)}`)}><Ic name="list" />{tr('desk.tasks.taskDetail')}</button>}
                                                    {x.taskId && <StudioButton org={org} taskId={x.taskId} code={x.code} mode="fix" />}
                                                </div>
                                            </td>
                                        </tr>
                                    )}
                                </Fragment>
                            ))}
                        </tbody>
                    </table>
                )}
                {s.allowed && <Away inStudio={list.map((x) => x.accountId)} />}
                {s.allowed && <TeamDay />}
            </main>
        </Shell>
    );
}

/** The rest of the team (from the chat directory: the teams this person leads, or every team for an admin): not in Studio
 * now, with whether they are online and a message button */
function Away({ inStudio }: { inStudio: string[] }) {
    const t = w();
    const { people } = usePeopleList();
    const admin = Boolean(account()?.roles.includes('admin'));
    const led = new Set((people?.people || []).flatMap((p) => p.groups).filter((g) => g.kind === 'team' && g.lead).map((g) => g.key));
    const me = account()?.id || '';
    const rest = (people?.people || []).filter((p) => p.id !== me && !inStudio.includes(p.id)
        && p.groups.some((g) => g.kind === 'team' && !g.lead && (admin || led.has(g.key) || g.key === people?.ownTeam)));
    if (!rest.length) return null;
    return (
        <section className="dk-away">
            <h2>{t.notInStudio} <span className="dk-muted">{rest.length}</span></h2>
            <ul className="dk-away-list">
                {rest.map((p) => (
                    <li key={p.id}>
                        <span className={cx('dk-online-dot', p.online && 'is-on')} role="img" aria-label={p.online ? t.onlineNow : t.offlineNow} />
                        <b>{p.name}</b>
                        <span className="dk-muted">{p.groups.filter((g) => g.kind === 'team').map((g) => g.name).join(' · ')}</span>
                        {!p.online && p.lastSeen && <span className="dk-muted">{fmtAgo(p.lastSeen)}</span>}
                        <button type="button" className="btn" onClick={() => void chatWith(p.id)}><Ic name="chat" />{t.chatWith}</button>
                    </li>
                ))}
            </ul>
        </section>
    );
}
