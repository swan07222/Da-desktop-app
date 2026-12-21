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

/** Verification code: digits only, at most 6 (a pasted "123 456" works). */
export function CodeInput(props: React.ComponentProps<'input'>) {
    return (
        <input {...props} className="au-code" type="text" name="code" inputMode="numeric" autoComplete="one-time-code" required autoFocus placeholder="000000"
            onInput={(e) => { const v = e.currentTarget.value.replace(/[^0-9]/g, '').slice(0, 6); if (v !== e.currentTarget.value) e.currentTarget.value = v; }} />
    );
}
