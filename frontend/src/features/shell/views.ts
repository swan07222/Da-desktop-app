// The role switcher: a person with several roles picks which one the app shows. The site makes the list of views, with their
// names and what waits in each (its page data, shared.views; only with two or more), and the menu of the chosen one: the app
// tells it which with the site's own cookie (channel app.setView). A view decides what is listed, never what is allowed.
import { useLayoutEffect } from 'react';
import { go, setShared } from '../../app/router';
import { call } from '../../shared/lib/bridge';
import { errorText } from '../../shared/lib/errorText';
import { createStore, useStore } from '../../shared/lib/store';
import type { PageObject, Shared, ViewChoice, ViewKey } from '../../shared/lib/types';
import { toast } from '../../shared/ui/overlay';
import { account, saveView, savedView, viewHome } from '../session/session';

const choices = createStore<ViewChoice[]>([]);
export const forgetViews = () => choices.set([]);

/** What a page of the site said (a link into another role's page switches the view there) */
function takeViews(list: ViewChoice[]) {
    choices.set(list);
    const id = account()?.id;
    const on = list.find((v) => v.on)?.key || '';
    if (!id || savedView(id) === on) return;
    saveView(id, on);
    void call('app.setView', on).catch(() => {});
}

/** The views offered, and the one shown ('': one role, everything is shown) */
export function useViews(shared: Shared): { list: ViewChoice[]; view: ViewKey | '' } {
    // (the app's own pages may come without the menu: what was last said stays)
    const said = shared.nav.length ? shared.views ?? [] : null;
    // biome-ignore lint/correctness/useExhaustiveDependencies: each page's own list, once
    useLayoutEffect(() => { if (said) takeViews(said); }, [shared]);
    const kept = useStore(choices);
    const list = said ?? kept;
    return { list, view: list.find((v) => v.on)?.key || '' };
}

/** The rail's items of each view; the rest (chats, notices, meetings, settings) is in every one */
const RAIL: Record<ViewKey, string[]> = {
    admin: ['tasks', 'web-tasks', 'studio', 'review', 'team', 'briefs', 'teams', 'trials'],
    review: ['studio', 'review'],
    leader: ['tasks', 'web-tasks', 'studio', 'review', 'team', 'briefs', 'teams', 'trials'],
    tasker: ['tasks', 'web-tasks', 'studio', 'teams', 'trials'],
    client: ['client']
};
const EVERYWHERE = ['chat', 'notices', 'meet', 'hall', 'start', 'settings'];
/** leads: there is a leader's view, and the team's briefs are there only. projects: the view's menu has general projects */
export function inView(view: ViewKey | '', key: string, { leads = false, projects = false } = {}) {
    if (!view || EVERYWHERE.includes(key)) return true;
    if (key === 'briefs' && view === 'admin' && leads) return false;
    return RAIL[view].includes(key) || (key === 'tasks' && view === 'review' && projects);
}

/** Chosen in the switcher: the site's menu of that view, then its start screen */
export async function switchView(key: ViewKey) {
    const a = account();
    if (!a) return;
    const was = savedView(a.id);
    try {
        await call('app.setView', key);
        const menu = await call<{ page?: PageObject }>('site.visit', '/chat', { method: 'GET' });
        if (account()?.id !== a.id) return;
        if (!menu?.page?.shared) throw new Error('no menu');
        saveView(a.id, key);
        setShared(menu.page.shared);
        choices.set(menu.page.shared.views ?? []);
        await go(viewHome(key, a), { own: true });
    } catch (e) {
        await call('app.setView', was).catch(() => {});
        toast.error(errorText(e));
    }
}
