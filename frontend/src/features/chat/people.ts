import { useEffect } from 'react';
import { getJson } from '../../shared/lib/api';
import { on } from '../../shared/lib/bridge';
import { useReconnect } from '../../shared/lib/live';
import { createStore, useStore } from '../../shared/lib/store';

export type PersonRow = {
    id: string; name: string; initials: string; photo: string; roles: string; group: string; online?: boolean; lastSeen?: string | null;
    groups: { key: string; kind: 'team' | 'org' | 'staff' | 'client'; name: string; lead?: boolean }[];
};
export type Directory = { people: PersonRow[]; ownTeam: string };

const directory = createStore<{ people: Directory | null; failed: boolean }>({ people: null, failed: false });
let asking: Promise<void> | null = null;

// Account changes and language switches invalidate both the cached directory and the request in flight.
export function forgetPeople() {
    asking = null;
    directory.set({ people: null, failed: false });
}
on('signed-out', forgetPeople);

export function loadPeople(): Promise<void> {
    if (directory.get().people) return Promise.resolve();
    if (asking) return asking;
    if (directory.get().failed) directory.patch({ failed: false });
    const request = getJson<Directory>('/chat/api/people').then(
        people => { if (asking === request) directory.set({ people, failed: false }); },
        () => { if (asking === request) directory.patch({ failed: true }); }
    ).finally(() => { if (asking === request) asking = null; });
    asking = request;
    return request;
}

export function usePeopleList() {
    const result = useStore(directory);
    useEffect(() => { void loadPeople(); }, []);
    useReconnect(loadPeople); // (nothing is asked when they are here)
    return { ...result, retry: loadPeople };
}

export const usePeople = () => usePeopleList().people;
/** The first role of a person, short, for the tag next to the name */
export const roleTag = (p: PersonRow | undefined) => (p ? roleText(p.roles).split(/, |、/)[0] || '' : '');
/** The site's roles; "Tasker · online/offline" (how the tasker works) is only "Tasker" here, so it is not read as being online */
export const roleText = (roles: string) => roles.replace(/Tasker · (?:online|offline)/g, 'Tasker').replace(/作业员（(?:在线|离线工具|离线)）/g, '作业员');
