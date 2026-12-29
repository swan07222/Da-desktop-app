// The account while the app is open: an admin may give this person another role or work group. The site tells only admins of it, so the
// app asks by itself, and what it shows by who they are follows without a reload: the rail, the lists, the people in Chat
import { useEffect } from 'react';
import { go, reload, setShared } from '../../app/router';
import { call, type Account } from '../../shared/lib/bridge';
import { useLiveSoon, usePoll, useReconnect } from '../../shared/lib/live';
import { useStore } from '../../shared/lib/store';
import type { PageObject } from '../../shared/lib/types';
import { toast } from '../../shared/ui/overlay';
import { w } from '../../shared/i18n/words';
import { refreshPeople } from '../chat/people';
import { loadReview } from '../review/review';
import { askRightsAgain } from '../shell/rights';
import { canWatch, loadTeamNow } from '../team/teamNow';
import { accountDoubt, homeHref, session } from './session';

/** What decides which screens and lists a person has */
const rightsOf = (a: Account) => JSON.stringify([[...a.roles].sort(), a.orgId || '', a.teamId || '']);

/** Another role, team or work group: everything the app asked once per sign-in is asked again, then the screen shown */
async function follow(was: Account, now: Account) {
    askRightsAgain();
    void refreshPeople();
    // (their lists stay on the screen until the answer is there)
    await Promise.all([loadReview(), loadTeamNow()]);
    // the site's menu: the app's own screens come without it, and keep the last one
    const menu = await call<{ page?: PageObject }>('site.visit', '/chat', { method: 'GET' }).catch(() => null);
    if (session.get().kind !== 'online') return;
    if (menu?.page?.shared) setShared(menu.page.shared);
    const here = location.pathname;
    const oldGroup = Boolean(was.orgId) && was.orgId !== now.orgId && here.startsWith(`/${encodeURIComponent(was.orgId)}/work`);
    if (oldGroup) await go(homeHref(now, await canWatch()), { replace: true, own: true });
    else await reload().catch(() => { /* the page's own next look tries again */ });
    toast(w().accountChanged);
}

let looking = false;
async function look(stopped: (a: Account) => void) {
    if (looking) return;
    looking = true;
    try {
        const now = await call<Account | null>('auth.me').catch(() => null); // (away, or the sign-in is over: 'signed-out' says so)
        const s = session.get();
        if (!now || s.kind !== 'online' || s.unchecked || s.account.id !== now.id) return;
        if (now.status !== 'active' || now.mustSetPassword) { stopped(now); return; }
        const same = rightsOf(now) === rightsOf(s.account);
        if (!same || now.name !== s.account.name || now.email !== s.account.email) session.set({ kind: 'online', account: now });
        if (!same) await follow(s.account, now);
    } finally { looking = false; }
}

/** stopped: the account may not work any more (suspended, a password to choose) */
export function AccountWatch({ stopped }: { stopped: (a: Account) => void }) {
    const ask = () => look(stopped);
    usePoll(ask, 60_000);
    useReconnect(ask);
    useLiveSoon('accounts', ask);
    // the site refused a list this person was shown
    const doubt = useStore(accountDoubt);
    // biome-ignore lint/correctness/useExhaustiveDependencies: each doubt is one look (trigger)
    useEffect(() => { if (doubt) void ask(); }, [doubt]);
    return null;
}
