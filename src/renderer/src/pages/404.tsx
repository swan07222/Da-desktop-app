import { t } from '../core/i18n';
import { useShared } from '../core/hooks';
import { Shell } from '../areas/shell/Shell';
import { PublicTop } from '../areas/shell/PublicTop';

export default function NotFound({ path }: { path: string }) {
    const { me } = useShared();
    const body = (
        <main id="main" className="nf">
            <p className="nf-code">404</p>
            <h1>{t('page.404.pageNotFound')}</h1>
            <p>{t('page.404.nothingWasFoundAt')}<span className="nf-path">{path}</span>{t('page.404.theLinkMayBeOut')}</p>
            <div className="nf-actions">
                {me?.active ? <a className="btn btn-primary" href="/desk/studio">{t('page.404.goToStart')}</a> : (
                    <><a className="btn btn-primary" href="/desk/studio">{t('page.404.homePage')}</a><a className="btn" href="/desk/studio">{t('page.404.signIn')}</a></>
                )}
            </div>
        </main>
    );
    // not in the workspace (signed out, or signed in but not let in yet): the public top with the language switch, and a way to sign out
    return me?.active ? <Shell>{body}</Shell> : <div className="dl-wrap"><PublicTop signOut={Boolean(me)} />{body}</div>;
}
