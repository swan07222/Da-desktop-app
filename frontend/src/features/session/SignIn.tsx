// The signed-out landing page. Credentials and one-time codes go through the desktop bridge.
import { FestivalBanner } from '../../shared/ui/FestivalBanner';
import { getLang, t } from '../../shared/i18n/i18n';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { call, isBridgeError, type Account, type CodeStep, type SignInAnswer } from '../../shared/lib/bridge';
import { CodeInput, PasswordInput } from './auth';
import { ErrorBox } from '../../shared/ui/form';
import { Ic } from '../../shared/ui/bits';
import { go as navigate } from '../../app/router';
import { changeLang, type SignedOutBy } from './session';
import { said, w } from '../../shared/i18n/words';
import { errorText as plainError } from '../../shared/lib/errorText';

type Step =
    | { kind: 'password' } | { kind: 'code-email' } | { kind: 'join' }
    | { kind: 'code'; joining: boolean; verifyToken: string; sentTo: string }
    | { kind: 'two-factor'; pendingToken: string };
type Kind = 'password' | 'code-email' | 'join';

function errorText(e: unknown) {
    if (!isBridgeError(e)) return plainError(e);
    if (e.code === 'no-site') return w().noSite;
    if (e.status === 0) return said(e) || w().unreachable;
    const wait = e.status === 429 && e.retryAfter ? ` (${Math.ceil(e.retryAfter / 60)} min)` : '';
    // the site's own words for a refused sign-in (wrong password, …); a bare code gets plain words
    return (e.message && e.message !== e.code ? e.message : plainError(e)) + wait;
}

/** why: the last sign-in ended by itself. newPassword: they forgot theirs and came in by an email code */
export function SignIn({ why, onSignedIn }: { why?: SignedOutBy; onSignedIn: (a: Account, o: { newPassword: boolean }) => Promise<void> }) {
    const words = w();
    const en = getLang() === 'en';
    const [name, setName] = useState('');
    const [note, setNote] = useState('');
    const [step, setStep] = useState<Step>({ kind: 'password' });
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [wait, setWait] = useState(0);
    // "Forgot password?": the email code signs in, and a new password is offered then
    const [forgot, setForgot] = useState(false);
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
            await onSignedIn(out.account, { newPassword: forgot });
        }
    };
    const submit = (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const v = (k: string) => String(f.get(k) || '').trim();
        if (step.kind === 'password' || step.kind === 'code-email' || step.kind === 'join') typed.current = v('email');
        if (step.kind === 'password') {
            setEmail(v('email'));
            void run(async () => answered(await call<SignInAnswer>('auth.login', v('email'), String(f.get('password') || ''))));
        } else if (step.kind === 'code-email' || step.kind === 'join') {
            const joining = step.kind === 'join';
            setEmail(v('email'));
            void run(async () => {
                const result = joining
                    ? await call<CodeStep>('auth.join', v('name'), v('email'), v('note'))
                    : await call<CodeStep>('auth.code', v('email'));
                go({ kind: 'code', joining, ...result });
                setWait(60);
            });
        } else if (step.kind === 'code') void run(async () => answered(await call<SignInAnswer>('auth.verify', step.verifyToken, v('code'))));
        else void run(async () => answered(await call<SignInAnswer>('auth.twoFactor', step.pendingToken, v('code'))));
    };
    const resend = () => {
        if (step.kind !== 'code' || wait > 0) return;
        void run(async () => { const s = await call<CodeStep>('auth.resend', step.verifyToken); setStep({ ...step, ...s }); setWait(60); });
    };
    // plain markup, not a component made here: that would be a new button on every tick of the resend countdown (its focus lost)
    const submitButton = (label: string) => <button type="submit" className="btn btn-primary" disabled={busy} aria-busy={busy}>{label}</button>;
    const joining = step.kind === 'join' || (step.kind === 'code' && step.joining);
    const title = step.kind === 'two-factor' ? t('page.two-factor.twoStepSignIn')
        : step.kind === 'code' ? t('page.auth.enterYourCode')
        : joining ? words.joinHeading : forgot ? words.forgotTitle : words.welcome;
    const switchTo = (kind: Kind, lost = false) => { setForgot(lost); go({ kind }); };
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
                        {why && !error && !joining && !forgot && (step.kind === 'password' || step.kind === 'code-email') && <p className="entry-why" role="status">{why === 'ended' ? words.signInEnded : words.settingsRestarted}</p>}
                        <ErrorBox className="dl-error" text={error} />
                        {step.kind === 'join' && <>
                            <p className="dl-sub">{words.joinHelp}</p>
                            <form className="dl-form" onSubmit={submit}>
                                <label>{words.yourName}
                                    <input name="name" value={name} onChange={e => setName(e.target.value)} required maxLength={60} autoComplete="name" autoFocus />
                                </label>
                                <label>{t('common.email')}
                                    <input type="email" name="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" required maxLength={200} />
                                </label>
                                <label>{words.joinNote}
                                    <textarea name="note" value={note} onChange={e => setNote(e.target.value)} maxLength={500} rows={2} />
                                </label>
                                {submitButton(t('page.auth.sendCode'))}
                            </form>
                        </>}
                        {step.kind === 'password' && <>
                            <form key="password" className="dl-form" onSubmit={submit}>
                                <label>{t('page.auth.emailOrAccountName')}
                                    <input type="text" name="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} required autoFocus={!email} maxLength={200} />
                                </label>
                                <div className="entry-pass">
                                    <label>{t('common.password')}
                                        <PasswordInput name="password" aria-label={t('common.password')} autoComplete="current-password" maxLength={200} required autoFocus={Boolean(email)} />
                                    </label>
                                    <button type="button" className="au-link entry-forgot" disabled={busy} onClick={() => switchTo('code-email', true)}>{words.forgotPassword}</button>
                                </div>
                                {submitButton(t('page.auth.signIn'))}
                            </form>
                            <button type="button" className="btn entry-alt" disabled={busy} onClick={() => switchTo('code-email')}><Ic name="mail" />{words.useCode}</button>
                        </>}
                        {step.kind === 'code-email' && <>
                            <p className="dl-sub">{forgot ? words.forgotLead : t('page.auth.enterYourEmailAndWell')}</p>
                            <form key="code" className="dl-form" onSubmit={submit}>
                                <label>{t('common.email')}
                                    <input type="email" name="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" inputMode="email" required autoFocus maxLength={200} />
                                </label>
                                {submitButton(t('page.auth.sendCode'))}
                            </form>
                            <button type="button" className="btn entry-alt" disabled={busy} onClick={() => switchTo('password')}><Ic name="lock" />{words.usePassword}</button>
                            {forgot && <p className="entry-keep">{words.forgotNoEmail}</p>}
                        </>}
                        {step.kind === 'code' && <>
                            <p className="dl-sub">{t('page.auth.weSentA6Digit')}<b>{step.sentTo}</b>{t('page.auth.itWorksFor10Minutes')}</p>
                            <form key="verify" className="dl-form" onSubmit={submit}>
                                <label>{t('page.auth.code')}<CodeInput pattern="[0-9]{6}" maxLength={20} title={t('page.auth.enterThe6DigitCode')} /></label>
                                {submitButton(joining ? words.verifyJoin : words.signIn)}
                            </form>
                            <div className="au-row">
                                <button type="button" className="au-link" disabled={wait > 0 || busy} onClick={resend}>{t('page.auth.resendCode')}{wait > 0 ? ` (${wait})` : ''}</button>
                                <button type="button" className="au-link" disabled={busy} onClick={() => switchTo(joining ? 'join' : 'code-email', forgot)}>{t('page.auth.changeEmail')}</button>
                            </div>
                            <p className="dl-note">{t('page.auth.checkYourSpamFolderToo')}</p>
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
