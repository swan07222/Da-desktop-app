import { useEffect } from 'react';
import { getJson } from '../../shared/lib/api';
import { on } from '../../shared/lib/bridge';
import { usePoll, useReconnect } from '../../shared/lib/live';
import { t } from '../../shared/i18n/i18n';
import { createStore, useStore } from '../../shared/lib/store';

export type PersonRow = {
    id: string; name: string; initials: string; photo: string; roles: string; group: string; online?: boolean; lastSeen?: string | null;
    groups: { key: string; kind: 'team' | 'org' | 'staff' | 'client'; name: string; lead?: boolean }[];
};
export type Directory = { people: PersonRow[]; ownTeam: string };

const directory = createStore<{ people: Directory | null; failed: boolean }>({ people: null, failed: false });
let asking: Promise<void> | null = null;
/** When the list came: an older one is asked for again when it is looked at (new people, another group) */
let cameAt = 0;
const OLD_MS = 60_000;

// Account changes and language switches invalidate both the cached directory and the request in flight.
export function forgetPeople() {
    asking = null;
    directory.set({ people: null, failed: false });
}
on('signed-out', forgetPeople);

export function loadPeople(): Promise<void> {
    return directory.get().people ? Promise.resolve() : ask();
}
/** Asked for again: the list that is there stays until the new one comes */
export function refreshPeople() {
    asking = null; // (one under way was asked before the change)
    return ask();
}

function ask(): Promise<void> {
    if (asking) return asking;
    if (directory.get().failed) directory.patch({ failed: false });
    const request = getJson<Directory>('/chat/api/people').then(
        people => { if (asking !== request) return; cameAt = Date.now(); directory.set({ people, failed: false }); },
        () => { if (asking === request && !directory.get().people) directory.patch({ failed: true }); }
    ).finally(() => { if (asking === request) asking = null; });
    asking = request;
    return request;
}

export function usePeopleList() {
    const result = useStore(directory);
    const look = () => (directory.get().people && Date.now() - cameAt < OLD_MS ? undefined : ask());
    // biome-ignore lint/correctness/useExhaustiveDependencies: when the list is opened
    useEffect(() => { void look(); }, []);
    useReconnect(look);
    usePoll(look, 5 * 60_000);
    return { ...result, retry: loadPeople };
}

export const usePeople = () => usePeopleList().people;
/** The first role of a person, short, for the tag next to the name */
export const roleTag = (p: PersonRow | undefined) => (!p ? '' : p.groups?.some((g) => g.kind === 'team' && g.lead) ? t('chat.dialogs.teamLeader') : roleText(p.roles).split(/, |、/)[0] || '');
/** The site's roles; "Tasker · online/offline" (how the tasker works) is only "Tasker" here, once for who works both ways, so it is not read as being online */
export const roleText = (roles: string) => [...new Set(roles.replace(/Tasker · (?:online|offline)/g, 'Tasker').replace(/作业员（(?:在线|离线工具|离线)）/g, '作业员').split(/, |、/))]
    .join(roles.includes('、') ? '、' : ', ');
