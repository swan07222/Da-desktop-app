// Sign in, in a modal over the Studio home (the site's sign-in form and words, website pages/auth.tsx and two-factor.tsx): a
// password or a code by email, then the two-step code when the account has it on. The answers come from the site's API
// (/api/v1/auth/*) through the main process: signing in is the first network the app makes. Joining is done on the website.
import { FestivalBanner } from '../../shared/ui/FestivalBanner';
import { getLang } from '../../shared/i18n/i18n';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { call, isBridgeError, type Account, type CodeStep, type SignInAnswer } from '../../shared/lib/bridge';
import { t } from '../../shared/i18n/i18n';
import { CodeInput, PasswordInput } from './auth';
import { ErrorBox } from '../../shared/ui/form';
import { Modal } from '../../shared/ui/overlay';
import { createStore } from '../../shared/lib/store';
import { w } from '../../shared/i18n/words';
import { errorText as plainError } from '../../shared/lib/errorText';

/** The sign-in modal is open */
export const signInOpen = createStore(false);

type Step =
    | { kind: 'password' } | { kind: 'code-email' }
    | { kind: 'code'; verifyToken: string; sentTo: string }
    | { kind: 'two-factor'; pendingToken: string };

function errorText(e: unknown) {
    if (!isBridgeError(e)) return plainError(e);
    if (e.code === 'no-site') return w().noSite;
    if (e.status === 0) return w().unreachable;
    const wait = e.status === 429 && e.retryAfter ? ` (${Math.ceil(e.retryAfter / 60)} min)` : '';
    // the site's own words for a refused sign-in (wrong password, …); a bare code gets plain words
    return (e.message && e.message !== e.code ? e.message : plainError(e)) + wait;
}

export function SignInModal({ onSignedIn, onClose }: { onSignedIn: (a: Account) => void | Promise<void>; onClose: () => void }) {
    const [step, setStep] = useState<Step>({ kind: 'password' });
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [wait, setWait] = useState(0);
    // the last email or account name that signed in on this PC (only the name, never a password)
    const typed = useRef('');
    const [email, setEmail] = useState(() => { try { return localStorage.getItem('m3d.lastEmail') || ''; } catch { return ''; } });
    useEffect(() => {
        if (wait <= 0) return undefined;
        const id = setTimeout(() => setWait((x) => x - 1), 1000);
        return () => clearTimeout(id);
    }, [wait]);

    const go = (s: Step) => { setStep(s); setError(''); };
    const run = async (fn: () => Promise<void>) => {
        if (busy) return;
        setBusy(true);
        setError('');
        try { await fn(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
    };
    const answered = async (out: SignInAnswer) => {
        if (out.pendingToken) go({ kind: 'two-factor', pendingToken: out.pendingToken });
        else if (out.account) {
            try { if (typed.current) localStorage.setItem('m3d.lastEmail', typed.current); } catch { /* private */ }
            await onSignedIn(out.account);
        }
    };
    const submit = (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const v = (k: string) => String(f.get(k) || '').trim();
        if (step.kind === 'password' || step.kind === 'code-email') typed.current = v('email');
        if (step.kind === 'password') { setEmail(v('email')); void run(async () => answered(await call<SignInAnswer>('auth.login', v('email'), String(f.get('password') || '')))); }
        else if (step.kind === 'code-email') { setEmail(v('email')); void run(async () => { const s = await call<CodeStep>('auth.code', v('email')); go({ kind: 'code', ...s }); setWait(60); }); }
        else if (step.kind === 'code') void run(async () => answered(await call<SignInAnswer>('auth.verify', step.verifyToken, v('code'))));
        else void run(async () => answered(await call<SignInAnswer>('auth.twoFactor', step.pendingToken, v('code'))));
    };
    const resend = () => {
        if (step.kind !== 'code' || wait > 0) return;
        void run(async () => { const s = await call<CodeStep>('auth.resend', step.verifyToken); setStep({ ...step, ...s }); setWait(60); });
    };
    const Submit = ({ children }: { children: string }) => <button type="submit" className="btn btn-primary" disabled={busy} aria-busy={busy}>{children}</button>;
    const title = step.kind === 'two-factor' ? t('page.two-factor.twoStepSignIn') : step.kind === 'code' ? t('page.auth.enterYourCode') : t('page.auth.signIn');
    return (
        <Modal title={title} onClose={onClose} className="dk-signin">
            <FestivalBanner lang={getLang()} />
            {step.kind === 'password' && <>
                <p className="dl-sub">{t('page.auth.signInWithYourEmail')}</p>
                <ErrorBox className="dl-error" text={error} />
                <form key="password" className="dl-form" onSubmit={submit}>
                    <label>{t('page.auth.emailOrAccountName')}
                        <input type="text" name="email" defaultValue={email} autoComplete="username" autoCapitalize="none" spellCheck={false} required autoFocus={!email} maxLength={200} />
                    </label>
                    <label>{t('common.password')}
                        <PasswordInput name="password" aria-label={t('common.password')} autoComplete="current-password" maxLength={200} required autoFocus={Boolean(email)} />
                    </label>
                    <Submit>{t('page.auth.signIn')}</Submit>
                </form>
                <p className="dl-note dl-alt"><a href="#code" onClick={(e) => { e.preventDefault(); go({ kind: 'code-email' }); }}>{t('page.auth.signInWithAnEmail')}</a></p>
            </>}
            {step.kind === 'code-email' && <>
                <p className="dl-sub">{t('page.auth.enterYourEmailAndWell')}</p>
                <ErrorBox className="dl-error" text={error} />
                <form key="code" className="dl-form" onSubmit={submit}>
                    <label>{t('common.email')}
                        <input type="email" name="email" defaultValue={email} autoComplete="email" inputMode="email" required autoFocus maxLength={200} />
                    </label>
                    <Submit>{t('page.auth.sendCode')}</Submit>
                </form>
                <p className="dl-note"><a href="#password" onClick={(e) => { e.preventDefault(); go({ kind: 'password' }); }}>{t('page.auth.signInWithEmailOr')}</a></p>
            </>}
            {step.kind === 'code' && <>
                <p className="dl-sub">{t('page.auth.weSentA6Digit')}<b>{step.sentTo}</b>{t('page.auth.itWorksFor10Minutes')}</p>
                <ErrorBox className="dl-error" text={error} />
                <form key="verify" className="dl-form" onSubmit={submit}>
                    <label>{t('page.auth.code')}<CodeInput pattern="[0-9]{6}" maxLength={20} title={t('page.auth.enterThe6DigitCode')} /></label>
                    <Submit>{t('page.auth.signIn')}</Submit>
                </form>
                <div className="au-row">
                    <button type="button" className="au-link" disabled={wait > 0 || busy} onClick={resend}>{t('page.auth.resendCode')}{wait > 0 ? ` (${wait})` : ''}</button>
                    <button type="button" className="au-link" onClick={() => go({ kind: 'code-email' })}>{t('page.auth.changeEmail')}</button>
                </div>
                <p className="dl-note">{t('page.auth.checkYourSpamFolderToo')}</p>
            </>}
            {step.kind === 'two-factor' && <>
                <p className="dl-sub">{t('page.two-factor.enterTheCodeFromYourApp')}</p>
                <ErrorBox className="dl-error" text={error} />
                <form key="two" className="dl-form" onSubmit={submit}>
                    <label>{t('page.two-factor.code')}<input className="au-code" type="text" name="code" autoComplete="one-time-code" required autoFocus maxLength={40} /></label>
                    <Submit>{t('page.two-factor.signIn')}</Submit>
                </form>
                <p className="dl-note">{t('page.two-factor.lostYourPhone')}</p>
            </>}
            <p className="dl-note">{w().signInLead} {w().stayIn30}</p>
            <p className="dl-note dk-invite">{w().askInvite}</p>
        </Modal>
    );
}
