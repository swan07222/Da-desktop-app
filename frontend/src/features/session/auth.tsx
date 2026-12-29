import { useRef, useState, type ReactNode } from 'react';
import { t } from '../../shared/i18n/i18n';
import { PublicTop } from '../shell/PublicTop';

/** Counts the server's answers on a page that stays open (a form answered with an error): as a key, it empties password boxes. */
export function useAnswers(props: object) {
    const seen = useRef({ props, n: 0 });
    if (seen.current.props !== props) seen.current = { props, n: seen.current.n + 1 };
    return seen.current.n;
}

export function AuthPage({ children, tabs, className = 'dl-wrap' }: { children: ReactNode; tabs?: ReactNode; className?: string }) {
    return (
        <main id="main" className={className}>
            <PublicTop />
            {tabs}
            <section className="dl-card">{children}</section>
        </main>
    );
}

/** A password box with a Show / Hide button: one typo in a password typed once is otherwise not seen */
export function PasswordInput(props: React.ComponentProps<'input'>) {
    const [shown, setShown] = useState(false);
    return (
        <span className="pw-wrap">
            <input autoCapitalize="none" spellCheck={false} {...props} type={shown ? 'text' : 'password'} />
            <button type="button" className="pw-eye" aria-label={shown ? t('page.auth.hidePassword') : t('page.auth.showPassword')} onClick={() => setShown((x) => !x)}>
                {shown ? t('page.auth.hide') : t('page.auth.show')}
            </button>
        </span>
    );
}
