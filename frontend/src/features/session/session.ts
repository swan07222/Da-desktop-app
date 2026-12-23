// The app's own state around the site's pages: signed in or not (offline tasker), the language, signing out. App.tsx listens.
import { call, type Account } from '../../shared/lib/bridge';
import { getLang, loadLocale, setLang, type Lang } from '../../shared/i18n/i18n';
import { createStore } from '../../shared/lib/store';

export type Session =
    | { kind: 'boot' }
    /** Signed out. Studio is available offline by explicit choice. */
    | { kind: 'offline'; screen: 'signin' | 'studio' | 'settings' }
    /** signed in, not let in yet (waiting for an admin) or the site not reachable now: Studio home, with a note */
    | { kind: 'waiting'; account: Account; unreachable: boolean }
    | { kind: 'online'; account: Account };

export const session = createStore<Session>({ kind: 'boot' });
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

export const lang = () => getLang();

/**
 * Sign out, the careful way: shots of my tasks worked on in Studio and not uploaded yet are named first (nothing on this PC
 * is ever deleted by signing out: the shots stay in Studio for the next sign-in)
 */
export async function signOutAsk() {
    const { confirm } = await import('../../shared/ui/overlay');
    const { w } = await import('../../shared/i18n/words');
    type Check = { notUploaded: { package: string; code: string }[]; transfers: number };
    const c = await call<Check>('auth.logoutCheck').catch(() => ({ notUploaded: [], transfers: 0 }) as Check);
    const names = c.notUploaded.map((x) => x.code || x.package);
    const text = [names.length ? w().signOutUnsent(names) : w().signOutSure, c.transfers ? w().signOutTransfers(c.transfers) : ''].filter(Boolean).join('\n\n');
    if (await confirm(text, { ok: w().signOut, danger: names.length > 0 || c.transfers > 0 })) await signOut();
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
    await leaveCall();
    if (session.get() !== leaving) return;
    await call('auth.logout').catch(() => {});
    // The signed-out event can arrive before the server acknowledges logout.
    if (session.get() !== leaving) return;
    showSignIn();
}

export function showSignIn() {
    history.replaceState({ m3d: 1 }, '', '/index.html');
    session.set({ kind: 'offline', screen: 'signin' });
}

export const signedIn = (account: Account) => {
    session.set(account.status === 'active' ? { kind: 'online', account } : { kind: 'waiting', account, unreachable: false });
};

/** The signed-in account (online or waiting), else null */
export function account(): Account | null {
    const s = session.get();
    return s.kind === 'online' || s.kind === 'waiting' ? s.account : null;
}

/** Home when signed in: Team now for admins and team leaders (watch: they may see it), a tasker's tasks, else Messages */
export function homeHref(a: Account | null = account(), watch = false) {
    if (!a) return '/desk/studio';
    if (watch || a.roles.includes('admin')) return '/desk/team';
    if (a.orgId) return `/${encodeURIComponent(a.orgId)}/work`;
    // a project reviewer (no work group): the review list
    if (a.roles.includes('review')) return '/desk/review';
    return '/chat';
}
