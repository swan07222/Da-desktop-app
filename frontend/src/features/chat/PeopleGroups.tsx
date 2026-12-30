import { t } from '../../shared/i18n/i18n';
import { Face, presence } from './parts';
import { roleText, type findPeople, type PersonRow } from './people';

export function PersonLine({ p, lead }: { p: PersonRow; lead?: boolean }) {
    const seen = presence(p.online, p.lastSeen);
    const rest = [lead ? t('chat.dialogs.teamLeader') : '', roleText(p.roles), p.group].filter(Boolean).join(' · ');
    return <small>{seen && <span className={p.online ? 'ch-online' : undefined}>{seen}</span>}{seen && rest ? ' · ' : ''}{rest}</small>;
}

/** People and teams found by words typed, under their teams (its leader first); a press opens the chat with that person. busy: whose is being opened */
export function PeopleGroups({ groups, busy, onPick }: { groups: ReturnType<typeof findPeople>; busy: string; onPick: (id: string) => void }) {
    return (
        <ul className="ch-list">
            {groups.map((g) => (
                <li key={g.key}>
                    <h3 className="ch-team-head"><b>{g.name}</b><small>{g.people.length}</small></h3>
                    <ul className="ch-team-people">
                        {g.people.map(({ p, lead }) => (
                            <li key={p.id}>
                                <button type="button" className="ch-person" disabled={Boolean(busy)} aria-busy={busy === p.id || undefined} onClick={() => onPick(p.id)}>
                                    <Face id={p.id} initials={p.initials} photo={p.photo} online={Boolean(p.online)} />
                                    <span className="ch-person-text"><b>{p.name}</b><PersonLine p={p} lead={lead} /></span>
                                </button>
                            </li>
                        ))}
                    </ul>
                </li>
            ))}
        </ul>
    );
}
