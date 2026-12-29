// The signed-out landing page. Credentials and two-step codes go through the desktop bridge.
import { FestivalBanner } from '../../shared/ui/FestivalBanner';
import { getLang, t } from '../../shared/i18n/i18n';
import { useRef, useState, type FormEvent } from 'react';
import { call, isBridgeError, type Account, type SignInAnswer } from '../../shared/lib/bridge';
import { PasswordInput } from './auth';
import { ErrorBox } from '../../shared/ui/form';
import { Ic } from '../../shared/ui/bits';
import { go as navigate } from '../../app/router';
import { changeLang, type SignedOutBy } from './session';
import { said, w } from '../../shared/i18n/words';
import { errorText as plainError } from '../../shared/lib/errorText';

type Step = { kind: 'password' } | { kind: 'forgot' } | { kind: 'join' } | { kind: 'two-factor'; pendingToken: string };

// the site's rule for a new account name (signing in takes any: older accounts are named by their email address)
const ACCOUNT_NAME = /^[\p{L}\p{M}\p{N}._\-@+]{3,64}$/u;

function errorText(e: unknown) {
    if (!isBridgeError(e)) return plainError(e);
    if (e.code === 'no-site') return w().noSite;
    if (e.status === 0) return said(e) || w().unreachable;
    const wait = e.status === 429 && e.retryAfter ? ` (${Math.ceil(e.retryAfter / 60)} min)` : '';
    // the site's own words for a refused sign-in (wrong password, …); a bare code gets plain words
    return (e.message && e.message !== e.code ? e.message : plainError(e)) + wait;
}

/** why: the last sign-in ended by itself */
export function SignIn({ why, onSignedIn }: { why?: SignedOutBy; onSignedIn: (a: Account) => Promise<void> }) {
    const words = w();
    const en = getLang() === 'en';
    const [name, setName] = useState('');
    const [note, setNote] = useState('');
    const [step, setStep] = useState<Step>({ kind: 'password' });
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    // the last account name that signed in on this PC (only the name, never a password; the key is from the email days)
    const typed = useRef('');
    const [account, setAccount] = useState(() => { try { return localStorage.getItem('m3d.lastEmail') || ''; } catch { return ''; } });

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
        const password = String(f.get('password') || '');
        if (step.kind === 'two-factor') { void run(async () => answered(await call<SignInAnswer>('auth.twoFactor', step.pendingToken, v('code')))); return; }
        typed.current = v('account');
        setAccount(typed.current);
        if (step.kind === 'password') void run(async () => answered(await call<SignInAnswer>('auth.login', typed.current, password)));
        else if (!ACCOUNT_NAME.test(typed.current)) setError(words.accountNameBad);
        else if (password !== String(f.get('confirm') || '')) setError(words.pwDiffer);
        else void run(async () => answered(await call<SignInAnswer>('auth.join', typed.current, v('name'), password, v('note'))));
    };
    const submitButton = (label: string) => <button type="submit" className="btn btn-primary" disabled={busy} aria-busy={busy}>{label}</button>;
    const joining = step.kind === 'join';
    const title = step.kind === 'two-factor' ? t('page.two-factor.twoStepSignIn')
        : joining ? words.joinHeading : step.kind === 'forgot' ? words.forgotTitle : words.welcome;
    const switchTo = (kind: 'password' | 'forgot' | 'join') => go({ kind });
    return (
        <main id="main" className="dk-signin">
            <header className="entry-top">
                <span className="brand"><img src="/static/img/logo-wordmark.webp" alt={t('ui.Shell.siteName')} width={436} height={128} /></span>
                <button type="button" className="btn btn-quiet" lang={en ? 'zh' : 'en'} onClick={() => void changeLang(en ? 'zh' : 'en')}><Ic name="translate" />{en ? '中文' : 'English'}</button>
                <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void navigate('/desk/settings', { replace: true })}><Ic name="sliders" />{words.settings}</button>
            </header>
            <div className="entry-stage">
                <aside className="entry-art">
                    <div className="entry-scene" aria-hidden="true">
                        <img width="840" height="560" src="/static/img/camera.webp" alt="" />
                    </div>
                    <strong>Ybtianke</strong>
                    <p>{words.signInLead}</p>
                </aside>
                <section className="entry-form" aria-labelledby="entry-title">
                    <FestivalBanner lang={getLang()} />
                    <div className="entry-options">
                        <button type="button" aria-pressed={!joining} disabled={busy} onClick={() => switchTo('password')}>{words.signIn}</button>
                        <button type="button" aria-pressed={joining} disabled={busy} onClick={() => switchTo('join')}>{words.join}</button>
                    </div>
                    <div key={step.kind} className="entry-step">
                        <h1 id="entry-title">{title}</h1>
                        {why && !error && step.kind === 'password' && <p className="entry-why" role="status">{why === 'ended' ? words.signInEnded : words.settingsRestarted}</p>}
                        <ErrorBox className="dl-error" text={error} />
                        {step.kind === 'join' && <>
                            <p className="dl-sub">{words.joinHelp}</p>
                            <form className="dl-form" onSubmit={submit}>
                                <label>{words.yourName}
                                    <input name="name" value={name} onChange={e => setName(e.target.value)} required maxLength={60} autoComplete="name" autoFocus />
                                </label>
                                <label>{words.accountName}
                                    <input type="text" name="account" value={account} onChange={e => setAccount(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={64} />
                                    <span className="dl-field-hint">{words.accountNameRule}</span>
                                </label>
                                <label>{t('common.password')}
                                    <PasswordInput name="password" aria-label={t('common.password')} autoComplete="new-password" maxLength={200} required />
                                </label>
                                <label>{words.passwordAgain}
                                    <PasswordInput name="confirm" aria-label={words.passwordAgain} autoComplete="new-password" maxLength={200} required />
                                </label>
                                <label>{words.joinNote}
                                    <textarea name="note" value={note} onChange={e => setNote(e.target.value)} maxLength={500} rows={2} />
                                </label>
                                {submitButton(words.createAccount)}
                            </form>
                        </>}
                        {step.kind === 'password' && <>
                            <form key="password" className="dl-form" onSubmit={submit}>
                                <label>{words.accountName}
                                    <input type="text" name="account" value={account} onChange={e => setAccount(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} required autoFocus={!account} maxLength={200} />
                                </label>
                                <div className="entry-pass">
                                    <label>{t('common.password')}
                                        <PasswordInput name="password" aria-label={t('common.password')} autoComplete="current-password" maxLength={200} required autoFocus={Boolean(account)} />
                                    </label>
                                    <button type="button" className="au-link entry-forgot" disabled={busy} onClick={() => switchTo('forgot')}>{words.forgotPassword}</button>
                                </div>
                                {submitButton(t('page.auth.signIn'))}
                            </form>
                        </>}
                        {step.kind === 'forgot' && <>
                            <p className="dl-sub">{words.forgotLead}</p>
                            <p className="dl-sub">{words.forgotByEmail}</p>
                            <div className="dl-form">
                                <button type="button" className="btn btn-primary" onClick={() => void call('app.openExternal', '/login/forgot').catch((e) => setError(errorText(e)))}>{words.forgotOnSite}</button>
                                <button type="button" className="btn" onClick={() => switchTo('password')}>{words.backToSignIn}</button>
                            </div>
                        </>}
                        {step.kind === 'two-factor' && <>
                            <p className="dl-sub">{t('page.two-factor.enterTheCodeFromYourApp')}</p>
                            <form key="two" className="dl-form" onSubmit={submit}>
                                <label>{t('page.two-factor.code')}<input className="au-code" type="text" name="code" autoComplete="one-time-code" required autoFocus maxLength={20} /></label>
                                {submitButton(t('page.two-factor.signIn'))}
                            </form>
                            <p className="dl-note">{t('page.two-factor.lostYourPhone')}</p>
                        </>}
                        {step.kind === 'password' && <p className="entry-keep">{words.stayIn}</p>}
                    </div>
                </section>
            </div>
            <footer>
                <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void navigate('/desk/studio', { replace: true })}><Ic name="cube" />{words.offlineStudio}</button>
            </footer>
        </main>
    );
}
