import { t } from '../core/i18n';
import { AuthPage, useAnswers } from '../areas/account/auth';
import { ErrorBox, Form, Submit } from '../ui/form';
import { signOutAsk } from '../desk/session';

type Props = { action: string; error: string; hasPassword: boolean; username: string; fields: { name: string; value: string }[] };

/** Asked before an important action. What was being sent travels along: the right password sends it again, to the same address. */
export default function ConfirmPassword(p: Props) {
    const n = useAnswers(p);
    const askCode = p.fields.some((x) => x.name === '_otp_ask');
    const fields = p.fields.filter((x) => x.name !== '_otp_ask');
    return (
        <AuthPage>
            <h1>{t('page.confirm-password.confirmItsYou')}</h1>
            {p.hasPassword ? (
                <>
                    <p className="dl-sub">{t('page.confirm-password.thisIsAnImportantAction')}</p>
                    <ErrorBox className="dl-error" text={p.error} />
                    <Form className="dl-form" action={p.action}>
                        {fields.map((x, i) => <input key={i} type="hidden" name={x.name} value={x.value} />)}
                        <input type="email" name="_user" defaultValue={p.username} autoComplete="username" hidden disabled />
                        <label>{t('common.password')}
                            <input key={n} type="password" name="_password" autoComplete="current-password" maxLength={200} required autoFocus />
                        </label>
                        {/* two-step sign-in is on: the app code too (the server marks it with a carried _otp_ask field) */}
                        {askCode && (
                            <label>{t('page.two-factor.code')}
                                <input key={`c${n}`} type="text" name="_otp" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} maxLength={20} required placeholder="000000" />
                            </label>
                        )}
                        <Submit className="btn btn-primary">{t('page.confirm-password.continue')}</Submit>
                    </Form>
                </>
            ) : (
                <>
                    <p className="dl-sub">{t('page.confirm-password.youHaveNoPasswordYet')}</p>
                    {/* the app's own sign-out (a form posted to /logout would only reload the window, still signed in) */}
                    <div className="dl-form"><button type="button" className="btn btn-primary" onClick={() => void signOutAsk()}>{t('ui.Shell.signOut')}</button></div>
                </>
            )}
            <p className="dl-note"><a href="/desk/studio">{t('common.cancel')}</a></p>
        </AuthPage>
    );
}
