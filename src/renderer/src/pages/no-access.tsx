import { t } from '../core/i18n';
import { Shell } from '../areas/shell/Shell';

export default function NoAccess({ area, active, viewOnly, superOnly }: { area: string; active: boolean; viewOnly?: boolean; superOnly?: boolean }) {
    return (
        <Shell>
            <main id="main" className="ac-main ac-narrow">
                <section className="ac-card ac-state">
                    <p className="ac-state-tag is-bad">{t('page.no-access.noAccess')}</p>
                    <h1>{t('page.no-access.yourAccountCantOpen')}{area}</h1>
                    {active ? (
                        <>
                            <p>{superOnly ? t('page.no-access.superOnly') : viewOnly ? t('page.no-access.adminViewOnly') : t('page.no-access.ifYouNeedAccessMessage')}</p>
                            <div className="ac-actions"><a className="btn btn-primary" href="/desk/studio">{t('page.no-access.goToMyWorkspaces')}</a><a className="btn" href="/chat">{t('page.no-access.messageAnAdmin')}</a></div>
                        </>
                    ) : <p>{t('page.no-access.yourAccountIsntActiveYet')} <a href="/desk/studio">{t('page.no-access.seeStatus')}</a></p>}
                </section>
            </main>
        </Shell>
    );
}
