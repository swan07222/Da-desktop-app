// Where the site's menu lets this person go, for the rail, the account menu and the Tasks tabs: their work groups, the general
// projects they work in, a client's projects, their plan and their pay. The app's own screens (/desk/…) may come without the
// menu, so the last one seen is kept until sign-out.
import { useLayoutEffect, useMemo } from 'react';
import { on } from '../../shared/lib/bridge';
import { t } from '../../shared/i18n/i18n';
import { createStore, useStore } from '../../shared/lib/store';
import type { NavGroup } from '../../shared/lib/types';

export type Place = { id: string; name: string; href: string; /** my open tasks there, when the menu counts them */ badge?: number };
export type Places = { groups: Place[]; projects: Place[]; client: boolean; plan: boolean; pay: boolean };

const NOWHERE: Places = { groups: [], projects: [], client: false, plan: false, pay: false };

/** A work group's tasks in an address: /<group>/work ('' for any other, a client's /client/work too) */
export const groupOf = (href: string) => {
    const id = /^\/([^/]+)\/work$/.exec(href.split(/[?#]/)[0])?.[1] || '';
    return id === 'client' ? '' : id;
};
/** A general project one works in: /work?production=<id> ('' for its other pages, which the site keeps for who runs it) */
export const projectOf = (href: string) => {
    const [path, query = ''] = href.split('#')[0].split('?');
    return path === '/work' ? new URLSearchParams(query).get('production') || '' : '';
};
export const projectHref = (id: string) => `/work?production=${encodeURIComponent(id)}`;
/** A screen of a general project's tasks (the list, one task) */
export const isProjectPath = (path: string) => /^\/work(?:\/items\/|$)/.test(path.split(/[?#]/)[0]);

/** The project's own number of a menu link to it: its tasks for who works in it, its overview (/work/project) for who runs it */
const linkedProject = (href: string) => projectOf(href.replace(/^\/work\/project(?=\?)/, '/work'));

export function readPlaces(nav: NavGroup[]): Places {
    const groups = new Map<string, Place>();
    const projects = new Map<string, Place>();
    /** A worker sees their group's shots under the projects' names: more than one in a group are one tab. org: the group's own name */
    const addGroup = (href: string, name: string, badge = 0, org = false) => {
        const id = groupOf(href);
        if (!id) return;
        const had = groups.get(id);
        const names = had?.name.split(', ') ?? [];
        groups.set(id, { id, href: `/${id}/work`, name: org || !had ? name : names.includes(name) ? had.name : [...names, name].join(', '), ...(had?.badge || badge ? { badge: Math.max(had?.badge ?? 0, badge) } : {}) });
    };
    let [client, plan, pay] = [false, false, false];
    for (const g of nav) {
        for (const p of g.projects ?? []) {
            const badge = Number(p.badge) || 0;
            const id = linkedProject(p.href);
            if (id && !projects.has(id)) projects.set(id, { id, name: p.name, href: projectHref(id), ...(badge ? { badge } : {}) });
            addGroup(p.href, p.name, badge);
        }
    }
    for (const g of nav) {
        const org = g.key.startsWith('org:');
        for (const it of [{ href: g.href }, ...g.items]) {
            const path = it.href.split(/[?#]/)[0];
            if (org || !groups.has(groupOf(it.href))) addGroup(it.href, g.name, 0, org);
            const id = projectOf(it.href);
            if (id && !projects.has(id)) projects.set(id, { id, name: g.name, href: projectHref(id) });
            client ||= path === '/client' || path === '/client/work';
            plan ||= path === '/plan';
            pay ||= path === '/earnings';
        }
    }
    return { groups: [...groups.values()], projects: [...projects.values()], client, plan, pay };
}

const seen = createStore<Places>(NOWHERE);
on('signed-out', () => seen.set(NOWHERE));
export const usePlaces = () => useStore(seen);
/** For the rail: the menu of the page shown, or the last one that came with a page; kept for the others (before anything is painted) */
export function useMenuPlaces(nav: NavGroup[]) {
    const last = usePlaces();
    const now = useMemo(() => (nav.length ? readPlaces(nav) : null), [nav]);
    useLayoutEffect(() => { if (now) seen.set(now); }, [now]);
    return now ?? last;
}

export const words = { client: () => t('delivery.ClientList.myProjects'), plan: () => t('page.plan.myPlan'), pay: () => t('page.earnings.myEarnings') };
