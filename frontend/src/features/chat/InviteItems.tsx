import { useEffect, useState } from 'react';
import { getJson } from '../../shared/lib/api';
import { Ic } from '../../shared/ui/bits';
import { act, type Mine } from '../hub/api';
import { hw } from '../hub/words';

/** In the menu of a direct chat: "Invite to <team>" for each team the reader manages. What came of it, or why not, are the site's words */
export function InviteItems({ accountId, close }: { accountId: string; close: () => void }) {
    const [teams, setTeams] = useState<Mine['manages']>([]);
    useEffect(() => {
        let gone = false;
        void getJson<Mine>('/api/v1/teams/mine').then((d) => { if (!gone) setTeams(d.manages || []); }, () => {});
        return () => { gone = true; };
    }, []);
    return teams.map((x) => (
        <button key={x.id} type="button" role="menuitem" onClick={() => { close(); void act(`/api/v1/teams/${encodeURIComponent(x.id)}/invites`, { accountId }); }}>
            <Ic name="users" />{hw().inviteTo(x.name)}
        </button>
    ));
}
