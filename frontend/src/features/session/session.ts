// The app's own state around the site's pages: signed in or not (offline tasker), the language, signing out. App.tsx listens.
import { call, type Account, type Words } from '../../shared/lib/bridge';
import { loadLocale, setLang, type Lang } from '../../shared/i18n/i18n';
import { createStore } from '../../shared/lib/store';
import type { Shared, ViewKey } from '../../shared/lib/types';

/** ended: the site no longer took the sign-in; restarted: the app's settings could not be read and began again */
export type SignedOutBy = 'ended' | 'restarted';
type Session =
    | { kind: 'boot' }
    /** Signed out. Studio is available offline by explicit choice. why: nobody pressed "Sign out", and the sign-in screen says so */
    | { kind: 'offline'; screen: 'signin' | 'studio' | 'settings'; why?: SignedOutBy }
    /**
     * signed in, not at work yet: waiting for an admin; the site not reachable now (says: words that help, when there are some);
     * or a password to choose: 'must' (the site opens nothing else before)
     */
    | { kind: 'waiting'; account: Account; unreachable: boolean; says?: Words | null; password?: 'must' }
    /** unchecked: opened with the chats kept on this PC; the site has not answered yet who this is */
    | { kind: 'online'; account: Account; unchecked?: boolean };

export const session = createStore<Session>({ kind: 'boot' });
/** Bumped when the site refuses something a person was shown: their account is asked for again (AccountWatch) */
export const accountDoubt = createStore(0);
export const doubtAccount = () => accountDoubt.set(accountDoubt.get() + 1);
/** Bumped when the language changes: the screens draw again */
export const langTick = createStore(0);

/** The words the app's own screens use from the site (core words, sign-in, two-step), loaded before the language is shown */
export async function loadWords(next: Lang) {
    await Promise.all([loadLocale(next, 'auth'), loadLocale(next, 'two-factor'), loadLocale(next, 'org-work')]).catch(() => {});
    setLang(next);
}

export async function changeLang(next: Lang) {
    const v = await call<Lang>('app.setLang', next).catch(() => next);
    await loadWords(v);
    // the contacts list (roles, groups) is cached in the old language
    void import('../chat/people').then(({ forgetPeople, loadPeople }) => {
        forgetPeople();
        if (session.get().kind === 'online') return loadPeople();
    });
    langTick.set(langTick.get() + 1);
    window.dispatchEvent(new Event('m3d:lang'));
    // signed in: the page again, in the other language (the site keeps the account's language)
    if (session.get().kind === 'online') {
        const { reload } = await import('../../app/router');
        void reload({ quiet: false }).catch(() => {});
    }
}

/**
 * Sign out, the careful way: first what would be lost (messages not sent, transfers under way), then the shots of my tasks
 * worked on in Studio and not uploaded yet (they stay on this PC for the next sign-in), with the question last
 */
export async function signOutAsk() {
    const { confirm } = await import('../../shared/ui/overlay');
    const { w } = await import('../../shared/i18n/words');
    const { unsentWords } = await import('../chat/unsent');
    type Check = { notUploaded: { package: string; code: string }[]; transfers: number };
    const [c, messages] = await Promise.all([
        call<Check>('auth.logoutCheck').catch(() => ({ notUploaded: [], transfers: 0 }) as Check), unsentWords().catch(() => 0)
    ]);
    const names = c.notUploaded.map((x) => x.code || x.package);
    const text = [
        messages ? w().signOutMessages(messages) : '', c.transfers ? w().signOutTransfers(c.transfers) : '',
        names.length ? w().signOutUnsent(names) : w().signOutSure
    ].filter(Boolean).join('\n\n');
    if (await confirm(text, { ok: w().signOut, danger: names.length > 0 || c.transfers > 0 || messages > 0 })) await signOut();
}

/** Signed out: a call still running ends (the microphone off), and is not joined again at the next sign-in */
export async function leaveCall() {
    try {
        const { calls } = await import('../calls/callStore');
        if (calls().get().active) await calls().leave();
    } catch { /* no call */ }
}

export async function signOut() {
    const leaving = session.get();
    const { forgetTeamNow } = await import('../team/teamNow');
    forgetTeamNow();
    const { forgetReview } = await import('../review/review');
    forgetReview();
    const { forgetViews } = await import('../shell/views');
    forgetViews();
    await leaveCall();
    if (session.get() !== leaving) return;
    await call('auth.logout').catch(() => {});
    // The signed-out event can arrive before the server acknowledges logout.
    if (session.get() !== leaving) return;
    showSignIn();
}

export function showSignIn(why?: SignedOutBy) {
    history.replaceState({ m3d: 1 }, '', '/index.html');
    session.set({ kind: 'offline', screen: 'signin', ...(why ? { why } : {}) });
}

export const signedIn = (account: Account) => {
    session.set(account.status === 'active' ? { kind: 'online', account } : { kind: 'waiting', account, unreachable: false });
};

/** The signed-in account (online or waiting), else null */
export function account(): Account | null {
    const s = session.get();
    return s.kind === 'online' || s.kind === 'waiting' ? s.account : null;
}

/** A signed-in account as the person of a page the app draws itself (the site's own pages say who they are for) */
export function personOf(a: Account | null): Shared['me'] {
    if (!a) return null;
    return {
        id: a.id, name: a.name, email: a.email, roles: a.roles, about: '', photo: '', active: a.status === 'active', staff: false, tasker: false, admin: a.roles.includes('admin'),
        initials: a.name.split(/\s+/).map((x) => x[0] || '').join('').slice(0, 2).toUpperCase()
    };
}

/**
 * Whether the app has this person's work group: its tasks are for who works online or runs it. A tasker who works offline
 * has another list, only on the website (org-offline): Studio is their screen here
 */
export const worksInGroup = (a: Account | null) => Boolean(a?.orgId && a.roles.some((r) => r === 'tasker_online' || r === 'admin'));

/**
 * In no team yet (a new account): no work for them until a leader takes them in. Admins, reviewers and clients need none, nor
 * does a tasker with a work group (one who left a team works on alone in the site's own group for that)
 */
export const noTeam = (a: Account | null) => Boolean(a && a.status === 'active' && !a.teamId && !a.roles.some((r) => ['admin', 'superadmin', 'review', 'client'].includes(r))
    && !(a.orgId && a.roles.some((r) => r === 'tasker_online' || r === 'tasker_offline')));

/** The role last chosen in the switcher, on this PC, per account ('': none) */
const viewKey = (accountId: string) => `m3d.view.${accountId}`;
export const savedView = (accountId: string): ViewKey | '' => { try { return (localStorage.getItem(viewKey(accountId)) || '') as ViewKey | ''; } catch { return ''; } };
export const saveView = (accountId: string, view: ViewKey | '') => { try { localStorage.setItem(viewKey(accountId), view); } catch { /* private */ } };
/** The start screen of a view */
export function viewHome(view: ViewKey, a: Account) {
    if (view === 'admin' || view === 'leader') return '/desk/team';
    if (view === 'review') return '/desk/review';
    if (view === 'client') return '/client';
    if (noTeam(a)) return '/chat';
    if (worksInGroup(a)) return `/${encodeURIComponent(a.orgId)}/work`;
    return a.orgId && a.roles.includes('tasker_offline') ? '/desk/studio' : '/chat';
}
/** Whether the account still has the role of a view (watch: it leads a team) */
function hasView(view: ViewKey, a: Account, watch: boolean) {
    const any = (...roles: string[]) => a.roles.some((r) => roles.includes(r));
    if (view === 'leader') return watch;
    if (view === 'admin') return any('admin', 'superadmin');
    if (view === 'tasker') return any('tasker_online', 'tasker_offline');
    return any(view);
}

/** The role whose screens are listed while the site offers no choice (one role only, or not asked yet), in the site's order */
export const ownView = (a: Account, watch: boolean): ViewKey | '' =>
    [savedView(a.id), ...(['admin', 'review', 'leader', 'tasker', 'client'] as const)].find((v) => v && hasView(v, a, watch)) || '';

/** Home when signed in: Team now for admins and team leaders (watch: they may see it), a tasker's tasks (offline: Studio), a client's projects, else (and without a team) Messages */
export function homeHref(a: Account | null = account(), watch = false) {
    if (!a) return '/desk/studio';
    const chosen = savedView(a.id);
    if (chosen && hasView(chosen, a, watch)) return viewHome(chosen, a);
    if (watch || a.roles.includes('admin')) return '/desk/team';
    if (noTeam(a)) return '/chat';
    if (worksInGroup(a)) return `/${encodeURIComponent(a.orgId)}/work`;
    // a project reviewer (no work group): the review list
    if (a.roles.includes('review')) return '/desk/review';
    if (a.roles.includes('client')) return '/client';
    if (a.orgId && a.roles.includes('tasker_offline')) return '/desk/studio';
    return '/chat';
}
