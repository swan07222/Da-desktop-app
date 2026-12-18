// The app's own pages (/desk/studio, /desk/settings). Signed in they sit inside the app's rail (Shell); signed out they have
// the app's small top bar (OfflineTop) with Sign in (a modal). OnWebsite: a website page the app does not draw.
import type { ReactNode } from 'react';
import { useShared } from '../shared/lib/hooks';
import { Shell } from '../features/shell/Shell';
import { Brand } from '../features/shell/PublicTop';
import { cx, Ic } from '../shared/ui/bits';
import { openOutside } from './router';
import { StudioPage } from '../features/studio/StudioPage';
import { SettingsPage } from '../features/settings/SettingsPage';
import { session } from '../features/session/session';
import { signInOpen } from '../features/session/SignIn';
import { useStore } from '../shared/lib/store';
import { w } from '../shared/i18n/words';

/** The top bar while signed out (or waiting for approval): Studio, Settings, Sign in (the language is in Settings only) */
export function OfflineTop({ screen }: { screen: string }) {
    const s = useStore(session);
    const t = w();
    const waiting = s.kind === 'waiting';
    return (
        <header className="site-bar shell-top is-solo dk-top">
            <Brand href="/desk/studio" className="top-brand" />
            <nav className="dk-top-nav" aria-label="Ybtianke">
                <a className={cx('dk-top-link', screen === 'studio' && 'is-on')} href="/desk/studio" aria-current={screen === 'studio' ? 'page' : undefined}><Ic name="cube" />{t.studio}</a>
                <a className={cx('dk-top-link', screen === 'settings' && 'is-on')} href="/desk/settings" aria-current={screen === 'settings' ? 'page' : undefined}><Ic name="sliders" />{t.settings}</a>
            </nav>
            <div className="site-bar-right">
                {waiting
                    ? <span className="dk-who">{s.account.name} · {s.kind === 'waiting' && s.unreachable ? '' : t.pending}</span>
                    : <button type="button" className="btn btn-primary" onClick={() => signInOpen.set(true)}><Ic name="user" />{t.signIn}</button>}
            </div>
        </header>
    );
}

function Frame({ children }: { children: ReactNode }) {
    const { me } = useShared();
    const ses = useStore(session);
    // the rail shows whenever someone is signed in, even when the page object was made before the account was known
    return me || ses.kind === 'online' ? <Shell>{children}</Shell> : <>{children}</>;
}

export function DeskStudio() {
    return <Frame><StudioPage signedIn /></Frame>;
}

export function DeskSettings() {
    return <Frame><SettingsPage signedIn /></Frame>;
}

/** A page of the website the app does not draw (a form led there, or an old link): one button opens it in the browser */
export function OnWebsite() {
    const { path } = useShared();
    const t = w();
    return (
        <Frame>
            <main id="main" className="dk-main">
                <div className="dk-card dk-onsite">
                    <h1>{t.onWebsiteTitle}</h1>
                    <p className="dk-note">{t.onWebsiteLead}</p>
                    <p><button type="button" className="btn btn-primary" onClick={() => openOutside(path || '/start')}><Ic name="link" />{t.openWebsite}</button></p>
                </div>
            </main>
        </Frame>
    );
}
