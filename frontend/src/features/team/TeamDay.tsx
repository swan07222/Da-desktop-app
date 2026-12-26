// The team's day (Team now, #96 and #100): per team, each member's claimed, uploaded, team passed and returned, approved,
// rejected and average score for one day (team.day: the site's /api/v1/app/day; leaders their teams, admins all), and
// "Export CSV" (team.dayCsv: the site's own day.csv, saved by the main process).
import { useEffect, useMemo, useState } from 'react';
import { usePeopleList } from '../chat/people';
import { call, isUnknownChannel } from '../../shared/lib/bridge';
import { toast } from '../../shared/ui/overlay';
import { Loading } from '../../shared/ui/ScreenState';
import { t as tr } from '../../shared/i18n/i18n';
import { said, w } from '../../shared/i18n/words';

type Member = { accountId: string; name: string; claimed: number; uploaded: number; teamPassed: number; teamReturned: number; approved: number; rejected: number; average: number | null };
type Team = { id: string; name: string; members: Member[]; totals?: Partial<Member> };
const zero = { claimed: 0, uploaded: 0, teamPassed: 0, teamReturned: 0, approved: 0, rejected: 0, average: null };
/**
 * The site lists only the members something was recorded for that day: every member of the team is shown (from the chat
 * directory: team:<id> groups, leaders left out as in Team now), the quiet ones with zeros, so the table names the whole team
 */
function withRoster(teams: Team[], people: { id: string; name: string; groups: { key: string; kind: string; lead?: boolean }[] }[]): Team[] {
    return teams.map((team) => {
        const have = new Set(team.members.map((m) => m.accountId));
        const more = people.filter((p) => !have.has(p.id) && p.groups.some((g) => g.kind === 'team' && g.key === `team:${team.id}` && !g.lead))
            .map((p) => ({ accountId: p.id, name: p.name, ...zero }));
        return { ...team, members: [...team.members, ...more].sort((a, b) => String(a.name).localeCompare(String(b.name))) };
    });
}
/** Beijing's day, as the site counts them (not this PC's) */
const today = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);

/** One day's teams: never another day's while it loads, and a failure is not an empty day */
export function useTeamDay(day: string) {
    const [got, setGot] = useState<{ day: string; teams: Team[] | null } | null>(null);
    const [missing, setMissing] = useState(false);
    const [turn, setTurn] = useState(0);
    // biome-ignore lint/correctness/useExhaustiveDependencies: turn asks again (a trigger)
    useEffect(() => {
        let gone = false;
        void call<{ teams?: Team[] }>('team.day', day).then((r) => { if (!gone) setGot({ day, teams: r?.teams || [] }); }, (e) => {
            if (gone) return;
            if (isUnknownChannel(e)) setMissing(true); else setGot({ day, teams: null });
        });
        return () => { gone = true; };
    }, [day, turn]);
    const mine = got?.day === day ? got : null;
    return { teams: mine?.teams ?? null, failed: Boolean(mine && !mine.teams), missing, retry: () => { setGot(null); setTurn((n) => n + 1); } };
}

export function TeamDay() {
    const t = w();
    const [day, setDay] = useState(today);
    const { teams, failed, missing, retry } = useTeamDay(day);
    const { people } = usePeopleList();
    const shown = useMemo(() => (teams ? withRoster(teams, people?.people || []) : null), [teams, people]);
    if (missing) return null;
    // the site's own CSV, saved into the downloads folder by the main process (progress in the transfer dock)
    const exportCsv = async () => {
        try {
            const out = await call<{ id?: string; cancelled?: boolean }>('team.dayCsv', day);
            if (out?.id) toast(t.exported);
        } catch (e) { toast.error(said(e as { zh?: string; en?: string }) || t.loadFailed); }
    };
    const n = (v: number | null | undefined) => (typeof v === 'number' ? v : '—');
    return (
        <section className="dk-day">
            <div className="dk-head">
                <h2 className="dk-h2">{t.dayTitle}</h2>
                <div className="dk-actions">
                    <label className="dk-muted">{t.dayPick} <input type="date" value={day} max={today()} onChange={(e) => e.target.value && setDay(e.target.value)} /></label>
                    <button type="button" className="btn" onClick={() => void exportCsv()}>{t.exportCsv}</button>
                </div>
            </div>
            {!shown && !failed && <Loading />}
            {failed && <p className="dk-empty" role="alert">{t.loadFailed} <button type="button" className="dk-link" onClick={retry}>{tr('common.tryAgain')}</button></p>}
            {shown && !shown.length && <p className="dk-empty">{t.dayNone}</p>}
            {shown?.map((team) => (
                <table key={team.id} className="dk-shots dk-team-table">
                    <caption className="dk-muted">{team.name}{!team.totals || Object.values(team.totals).every((v) => !v) ? ` · ${t.dayNone}` : ''}</caption>
                    <thead><tr>{t.dayCols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
                    <tbody>
                        {team.members.map((m) => (
                            <tr key={m.accountId}>
                                <td><b>{m.name}</b></td><td>{m.claimed}</td><td>{m.uploaded}</td><td>{m.teamPassed}</td><td>{m.teamReturned}</td>
                                <td>{m.approved}</td><td>{m.rejected}</td><td>{typeof m.average === 'number' ? m.average.toFixed(1) : '—'}</td>
                            </tr>
                        ))}
                        {team.totals && (
                            <tr className="dk-total">
                                <td>{t.dayTotal}</td>
                                <td>{n(team.totals.claimed)}</td><td>{n(team.totals.uploaded)}</td><td>{n(team.totals.teamPassed)}</td><td>{n(team.totals.teamReturned)}</td>
                                <td>{n(team.totals.approved)}</td><td>{n(team.totals.rejected)}</td><td>{typeof team.totals.average === 'number' ? team.totals.average.toFixed(1) : '—'}</td>
                            </tr>
                        )}
                    </tbody>
                </table>
            ))}
        </section>
    );
}
