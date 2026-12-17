import { t } from '../core/i18n';
import { useShared } from '../core/hooks';
import { Shell } from '../areas/shell/Shell';
import { PublicTop } from '../areas/shell/PublicTop';

type Props = { status: number; title: string; message: string; back: { href: string; label: string } | null; home: string };

export default function ErrorPage({ status, title, message, back, home }: Props) {
    const { me } = useShared();
    const body = (
        <main id="main" className="nf">
            <p className="nf-code">{status}</p>
            <h1>{title}</h1>
            <p>{message}</p>
            <div className="nf-actions">
                {back && <a className="site-btn is-primary" href={back.href}>{back.label}</a>}
                <a className={`site-btn${back ? '' : ' is-primary'}`} href={home}>{t('page.error.goToStart')}</a>
            </div>
        </main>
    );
    // not in the workspace (signed out, or signed in but not let in yet): the public top with the language switch, and a way to sign out
    return me?.active ? <Shell>{body}</Shell> : <div className="dl-wrap"><PublicTop signOut={Boolean(me)} />{body}</div>;
}
