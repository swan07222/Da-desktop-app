import { useEffect, useState } from 'react';
import { getJson, postJson } from '../../shared/lib/api';
import { on } from '../../shared/lib/bridge';
import { usePoll, useReconnect } from '../../shared/lib/live';
import { t } from '../../shared/i18n/i18n';
import { createStore, useStore } from '../../shared/lib/store';
import { hw } from '../hub/words';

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

/** Someone starts looking for people: who joined since is found too. Read again unless it was within the last minute */
export const lookAtPeople = () => (directory.get().people && Date.now() - cameAt < OLD_MS ? undefined : ask());

export function usePeopleList() {
    const result = useStore(directory);
    useEffect(() => { void lookAtPeople(); }, []);
    useReconnect(lookAtPeople);
    usePoll(lookAtPeople, 5 * 60_000);
    return { ...result, retry: loadPeople };
}

/**
 * Account names are in no list: the site is asked who has exactly the one typed, from 3 characters and once the typing pauses.
 * id: the person's ('': nobody); asking: the answer is still to come
 */
export function useAccountName(typed: string) {
    const [found, setFound] = useState({ typed: '', id: '' });
    const long = typed.length >= 3;
    useEffect(() => {
        if (!long) return;
        let live = true;
        const answer = (id: string) => { if (live) setFound({ typed, id }); };
        const timer = setTimeout(() => void postJson<{ id: string }>('/chat/api/find', { account: typed }).then((d) => answer(d.id), () => answer('')), 400);
        return () => { live = false; clearTimeout(timer); };
    }, [typed, long]);
    const here = long && found.typed === typed;
    return { id: here ? found.id : '', asking: long && !here };
}

/** What a group of people is called: the team's name, else what its people are */
const groupName = (g: PersonRow['groups'][number]) => g.name || (g.kind === 'client' ? t('chat.dialogs.clients') : g.kind === 'staff' ? t('chat.dialogs.staff') : t('chat.dialogs.otherTaskers'));
/** The words are in a person's name, or in the name of a team of theirs */
export const isFound = (p: PersonRow, words: string) => p.name.toLowerCase().includes(words) || p.groups.some((g) => groupName(g).toLowerCase().includes(words));

type Group = { key: string; name: string; rank: number; people: { p: PersonRow; lead: boolean }[] };
const RANK = { team: 1, org: 2, staff: 3, client: 4 };
const NO_GROUP: PersonRow['groups'] = [{ key: 'none', name: '', kind: 'org' }];
/**
 * Who the words typed find, under their teams: a team by its name with everybody in it (its leader first), a person by theirs, once.
 * The own team comes first, then other teams, groups, staff, clients. account: who has the account name typed; skip: left out
 */
export function findPeople(d: Directory, typed: string, account: string, skip: Set<string>): Group[] {
    const words = typed.toLowerCase();
    const map = new Map<string, Group>();
    for (const p of d.people) {
        if (skip.has(p.id)) continue;
        for (const g of p.groups.length ? p.groups : NO_GROUP) {
            if (!map.has(g.key)) map.set(g.key, { key: g.key, name: groupName(g), rank: g.key === d.ownTeam ? 0 : RANK[g.kind], people: [] });
            map.get(g.key)!.people.push({ p, lead: Boolean(g.lead) });
        }
    }
    const listed = new Set<string>();
    const found = [...map.values()].sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name)).map((g) => {
        const team = g.name.toLowerCase().includes(words);
        const people = g.people.filter(({ p }) => team || (!listed.has(p.id) && (p.id === account || p.name.toLowerCase().includes(words))));
        for (const { p } of people) listed.add(p.id);
        return { ...g, people: people.sort((a, b) => Number(b.lead) - Number(a.lead) || a.p.name.localeCompare(b.p.name)) };
    }).filter((g) => g.people.length);
    // an account the list does not have (yet): by the name typed
    if (account && !skip.has(account) && !d.people.some((p) => p.id === account)) {
        const p = { id: account, name: typed, initials: typed.slice(0, 1).toUpperCase(), photo: '', roles: '', group: '', groups: [] };
        found.push({ key: 'account', name: hw().accountName, rank: 5, people: [{ p, lead: false }] });
    }
    return found;
}

export const usePeople = () => usePeopleList().people;
/** The first role of a person, short, for the tag next to the name */
export const roleTag = (p: PersonRow | undefined) => (!p ? '' : p.groups?.some((g) => g.kind === 'team' && g.lead) ? t('chat.dialogs.teamLeader') : roleText(p.roles).split(/, |、/)[0] || '');
/** The site's roles; "Tasker · online/offline" (how the tasker works) is only "Tasker" here, once for who works both ways, so it is not read as being online */
export const roleText = (roles: string) => [...new Set(roles.replace(/Tasker · (?:online|offline)/g, 'Tasker').replace(/作业员（(?:在线|离线工具|离线)）/g, '作业员').split(/, |、/))]
    .join(roles.includes('、') ? '、' : ', ');
