import { t } from '../../shared/i18n/i18n';
import { Form, Submit } from '../../shared/ui/form';
import { type Head, TaskPage } from './parts';
import { PlaceTabs } from './PlaceTabs';

/** A project's terms, accepted once (again when they change) before its tasks open. item: the task they came for */
export default function WorkAgreePage(p: Head & { terms: string; item: string }) {
    return (
        <TaskPage head={p} top={<PlaceTabs here={p.production.id} />} title={t('page.work-agree.title')} lead={p.production.title}>
            <div className="br-card">
                <p className="br-note">{p.terms}</p>
                <Form action="/work/agree" className="wo-gap">
                    <input type="hidden" name="production" value={p.production.id} />
                    {p.item && <input type="hidden" name="item" value={p.item} />}
                    <label className="wo-check"><input type="checkbox" required />{t('page.work-agree.agree')}</label>
                    <div className="br-actions wo-gap"><Submit className="btn btn-primary">{t('page.work-agree.go')}</Submit></div>
                </Form>
            </div>
        </TaskPage>
    );
}
