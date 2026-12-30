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
import { account, ownView, saveView, savedView, viewHome } from '../session/session';

const choices = createStore<ViewChoice[]>([]);
export const forgetViews = () => choices.set([]);

/** The views the site offers, with the one the person chose as the one shown; one they never chose, or have no more: the site's */
function chosen(list: ViewChoice[]) {
    const id = account()?.id;
    const kept = id ? savedView(id) : '';
    return list.some((v) => v.key === kept) ? list.map((v) => ({ ...v, on: v.key === kept })) : list;
}

/** What a page of the site said: the views offered and what waits in each. Opening a page never changes which one is shown */
function takeViews(list: ViewChoice[]) {
    choices.set(list);
    const id = account()?.id;
    const on = chosen(list).find((v) => v.on)?.key || '';
    if (!id || savedView(id) === on) return;
    saveView(id, on);
    void call('app.setView', on).catch(() => {});
}

/** The views offered (none: one role), and the one shown. watch: this person leads a team */
export function useViews(shared: Shared, watch: boolean): { list: ViewChoice[]; view: ViewKey | '' } {
    // (the app's own pages may come without the menu: what was last said stays)
    const said = shared.nav.length ? shared.views ?? [] : null;
    // biome-ignore lint/correctness/useExhaustiveDependencies: each page's own list, once
    useLayoutEffect(() => { if (said) takeViews(said); }, [shared]);
    const kept = useStore(choices);
    const list = chosen(said ?? kept);
    const a = account();
    return { list, view: list.find((v) => v.on)?.key || (a ? ownView(a, watch) : '') };
}

/** The rail's items of each view; the rest (chats, meetings, projects, settings) is in every one */
const RAIL: Record<ViewKey, string[]> = {
    admin: ['review', 'team', 'briefs', 'teams', 'trials'],
    review: ['review', 'studio'],
    leader: ['tasks', 'web-tasks', 'studio', 'review', 'team', 'briefs', 'teams', 'trials'],
    tasker: ['tasks', 'web-tasks', 'studio', 'teams', 'trials'],
    client: ['client']
};
const EVERYWHERE = ['chat', 'group', 'meet', 'start', 'hall', 'settings'];
/** projects: the view's menu has general projects, which a reviewer sees as well */
export const inView = (view: ViewKey | '', key: string, projects = false) =>
    !view || EVERYWHERE.includes(key) || RAIL[view].includes(key) || (key === 'tasks' && view === 'review' && projects);

/** Chosen in the switcher: its buttons at once, then the site's menu of that view and its start screen */
export async function switchView(key: ViewKey) {
    const a = account();
    if (!a) return;
    const was = savedView(a.id);
    const show = (view: ViewKey | '') => { saveView(a.id, view); choices.set([...choices.get()]); };
    const still = () => account()?.id === a.id && savedView(a.id) === key;
    show(key);
    try {
        await call('app.setView', key);
        const menu = await call<{ page?: PageObject }>('site.visit', '/chat', { method: 'GET' });
        if (!still()) return;
        if (!menu?.page?.shared) throw new Error('no menu');
        setShared(menu.page.shared);
        choices.set(menu.page.shared.views ?? []);
        await go(viewHome(key, a), { own: true });
    } catch (e) {
        if (!still()) return;
        show(was);
        await call('app.setView', was).catch(() => {});
        toast.error(errorText(e));
    }
}
