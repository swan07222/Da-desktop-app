// "Choose your password", the site's own step inside the app, so nothing sends the person to a browser for it: before anything
// else when the site wants one (a new account, a password an admin gave), or offered after "Forgot password?" and an email code.
import { useEffect, useState, type FormEvent } from 'react';
import { call, isBridgeError, on, type Account } from '../../shared/lib/bridge';
import { w } from '../../shared/i18n/words';
import { errorText } from '../../shared/lib/errorText';
import { useMounted, useStable } from '../../shared/lib/hooks';
import { ErrorBox } from '../../shared/ui/form';
import { Loading } from '../../shared/ui/ScreenState';
import { toast } from '../../shared/ui/overlay';
import { go } from '../../app/router';
import { PasswordInput } from './auth';
import { signOutAsk } from './session';

/** What the site's form asks for (backend/net/api.js passwordForm) */
export type PasswordForm = { forced: boolean; askName: boolean; askCurrent: boolean; min: number; email: string };

/** must: nothing else of the site is open before; else onSkip leads on without a new password */
export function ChoosePassword({ must, onDone, onSkip }: { must: boolean; onDone: (a: Account) => Promise<void>; onSkip: () => void }) {
    const words = w();
    const [ask, setAsk] = useState<PasswordForm | null>(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    /** Refused so many times: the boxes start empty again */
    const [round, setRound] = useState(0);
    const alive = useMounted();
    /** The site's form as it is now; one that asks for nothing any more (set on the website, or its answer got lost) leads on */
    const look = async () => {
        const form = await call<PasswordForm>('auth.passwordForm');
        if (must && !form.forced) await onDone(await call<Account>('auth.me'));
        else if (alive()) setAsk(form);
    };
    const run = async (work: () => Promise<void>) => {
        setBusy(true);
        setError('');
        try { await work(); } catch (e) {
            // the site's own words for a password it does not take
            if (alive()) setError(isBridgeError(e) && e.code === 'password-refused' ? e.message : errorText(e));
        } finally { if (alive()) setBusy(false); }
    };
    // asked when the step opens, and again by itself when the site is back
    const askSite = useStable(() => { if (!ask && !busy) void run(look); });
    useEffect(() => {
        askSite();
        return on('net', (x) => { if (typeof x === 'boolean' ? x : x?.online !== false) askSite(); });
    }, [askSite]);
    const save = (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (busy) return;
        const f = new FormData(e.currentTarget);
        const v = (k: string) => String(f.get(k) || '');
        if (v('password') !== v('confirm')) { setError(words.pwDiffer); return; }
        void run(async () => {
            try {
                const account = await call<Account>('auth.setPassword', { password: v('password'), confirm: v('confirm'), name: v('name').trim(), current: v('current') });
                toast(words.pwSaved);
                await onDone(account);
            } catch (err) {
                if (alive()) setRound((n) => n + 1);
                // no answer: it may have been set all the same
                if (!isBridgeError(err) || err.code !== 'password-refused') await look().catch(() => {});
                throw err;
            }
        });
    };
    return (
        <main id="main" className="dl-wrap dk-password">
            <section className="dl-card">
                <h1>{must ? words.pwTitle : words.pwNewTitle}</h1>
                <p className="dl-sub">{must ? words.pwLead(ask?.email || '') : words.pwNewLead}</p>
                <ErrorBox className="dl-error" text={error} />
                {!ask && (error ? <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void run(look)}>{words.retry}</button> : <Loading />)}
                {ask && (
                    <form className="dl-form" onSubmit={save}>
                        {ask.askName && (
                            <label>{words.yourName}
                                <input type="text" name="name" autoComplete="name" required maxLength={40} autoFocus />
                                <span className="dl-field-hint">{words.pwNameHint}</span>
                            </label>
                        )}
                        {ask.askCurrent && (
                            <label>{words.pwCurrent}
                                <PasswordInput key={round} name="current" aria-label={words.pwCurrent} autoComplete="current-password" maxLength={200} required autoFocus={!ask.askName} />
                            </label>
                        )}
                        <label>{words.pwNew}
                            <PasswordInput key={round} name="password" aria-label={words.pwNew} aria-describedby="pw-rule" autoComplete="new-password" minLength={ask.min} maxLength={200} required autoFocus={!ask.askCurrent && (!ask.askName || round > 0)} />
                        </label>
                        <label>{words.pwAgain}
                            <PasswordInput key={round} name="confirm" aria-label={words.pwAgain} autoComplete="new-password" minLength={ask.min} maxLength={200} required />
                        </label>
                        <p className="dl-field-hint" id="pw-rule">{words.pwRule(ask.min)}</p>
                        <button type="submit" className="btn btn-primary" disabled={busy} aria-busy={busy}>{words.pwSave}</button>
                    </form>
                )}
                <div className="au-row dk-password-else">
                    {must ? <>
                        <button type="button" className="au-link" onClick={() => void go('/desk/studio')}>{words.offlineStudio}</button>
                        <button type="button" className="au-link" disabled={busy} onClick={() => void signOutAsk()}>{words.signOut}</button>
                    </> : <button type="button" className="au-link" disabled={busy} onClick={onSkip}>{words.pwSkip}</button>}
                </div>
            </section>
        </main>
    );
}
