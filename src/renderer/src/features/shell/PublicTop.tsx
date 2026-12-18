// The top of the pages outside the workspace (sign-in, not found, the public work bar), and the pieces the workspace's
// own top bar shares with it: logo, test-site note, skip link, language switch, sign out
import { useEffect } from 'react';
import { t } from '../../shared/i18n/i18n';
import { useShared } from '../../shared/lib/hooks';
import { mayLeave } from '../../app/router';
import { cx, Ic } from '../../shared/ui/bits';
import { confirm } from '../../shared/ui/overlay';
import { changeLang, signOut } from '../session/session';

export function Brand({ href = '/desk/studio', className }: { href?: string; className?: string }) {
    return <a className={cx('brand', className)} href={href}><img src="/static/img/logo-wordmark.webp" alt={t('ui.Shell.siteName')} width={436} height={128} /></a>;
}
export function TestSite() {
    return useShared().testSite ? <div className="test-site" role="note">{t('ui.Shell.testSiteEverythingHereIs')}</div> : null;
}

/** Sign out (the app: the main process forgets the sign-in; the window goes back to the offline Studio home) */
export function signOutClean(e: { preventDefault(): void }) {
    e.preventDefault();
    try { localStorage.removeItem('m3d.dispatch.recentTargets'); } catch { /* storage blocked */ }
    void signOut();
}
export const SkipLink = () => <a className="skip-link" href="#main" data-native>{t('ui.Shell.skipToContent')}</a>;

/** Something was typed or picked on this page (or in a window over it) and not sent yet: the language switch would lose it.
 *  Watched by events, since React keeps a controlled field's default in step with what is typed */
let typed = false;
if (typeof document !== 'undefined') {
    const onPage = (e: Event) => (e.target as Element | null)?.closest?.('#main, dialog, [role="dialog"]');
    document.addEventListener('input', (e) => { if (onPage(e)) typed = true; }, true);
    document.addEventListener('change', (e) => { if (onPage(e)) typed = true; }, true);
    document.addEventListener('submit', (e) => { if (onPage(e)) typed = false; }, true);
}

/** The button names the language it changes to; inside the workspace (now) the one in use. */
export function LangToggle({ now }: { now?: boolean }) {
    const { lang, path } = useShared();
    const en = lang === 'en';
    // another page: nothing typed on it yet
    // biome-ignore lint/correctness/useExhaustiveDependencies: another page (path) resets it (a trigger)
    useEffect(() => { typed = false; }, [path]);
    // The page is built anew in the other language: ask the page first (an upload running), then whether typed text may go
    const flip = async () => {
        if (!mayLeave()) return;
        if (typed && !(await confirm(t('ui.Shell.langLosesTyping'), { ok: t('ui.Shell.switchLanguageAnyway') }))) return;
        typed = false;
        await changeLang(en ? 'zh' : 'en');
    };
    return (
        <div className="pub-lang" role="group" aria-label="语言 / Language">
            {now ? (
                // inside the workspace: just a globe; the tooltip says which language is on and what a click does
                <button type="button" onClick={() => void flip()} className="lang-btn ic-only" title={en ? 'English · 切换到中文' : '中文 · Switch to English'} aria-label={en ? 'English · 切换到中文' : '中文 · Switch to English'}>
                    <Ic name="translate" />
                </button>
            ) : (
                <button type="button" onClick={() => void flip()} className="lang-btn" title={en ? '切换到中文' : 'Switch to English'} aria-label={en ? '中文 · 切换到中文' : 'English · Switch to English'}>
                    <span className="lang-name" lang={en ? 'zh-CN' : 'en'}>{en ? '中文' : 'English'}</span>
                </button>
            )}
        </div>
    );
}

/** Pages without a menu (sign-in, not found): logo, language. */
/** Top of the pages outside the workspace; signOut: signed in but not let in yet (waiting, turned off), so a way out */
export function PublicTop({ back = true, signOut: out = false }: { back?: boolean; signOut?: boolean }) {
    return (
        <>
            <TestSite />
            <SkipLink />
            <Brand className="dl-brand" />
            <div className="dl-top">
                {back && <a className="dl-back" href="/desk/studio"><Ic name="arrow-left" />Ybtianke Studio</a>}
                <LangToggle />
                {out && <button className="lang-btn" type="button" onClick={signOutClean}><Ic name="logout" />{t('ui.Shell.signOut')}</button>}
            </div>
        </>
    );
}
