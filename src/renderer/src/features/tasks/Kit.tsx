import { t } from '../../shared/i18n/i18n';

/** The packing kit's address (workbench/routes/index.js): signed-in workers and staff, whatever their group */
export const KIT_URL = '/work/tasker-kit.zip';

/** The one way to make a package: what the kit does, what it needs, and its download */
export function Kit({ link = true }: { link?: boolean }) {
    return (
        <div className="og-addon og-kit">
            <div>
                <h3>{t('workbench.Kit.title')}</h3>
                <p>{t('workbench.Kit.what')}</p>
                <p>{t('workbench.Kit.needs')}</p>
            </div>
            {link && <a className="btn btn-primary og-addon-btn" href={KIT_URL} download="ybtianke-packing-kit.zip">{t('workbench.Kit.download')}</a>}
        </div>
    );
}
