// The frame of these screens (features/shell/Page), and the site's words when it did not answer.
import type { ReactNode } from 'react';
import { Page as Frame } from '../shell/Page';
import { Loading } from '../../shared/ui/ScreenState';
import { t } from '../../shared/i18n/i18n';

export function Page({ title, actions, loading, error, retry, children }: { title: string; actions?: ReactNode; loading?: boolean; error?: string; retry?: () => void; children: ReactNode }) {
    return (
        <Frame className="hb-page" title={title} actions={actions}>
            {error && <p className="dk-note is-error" role="alert">{error} {retry && <button type="button" className="btn btn-small" onClick={retry}>{t('common.tryAgain')}</button>}</p>}
            {loading && !error ? <Loading /> : children}
        </Frame>
    );
}
export const Card = ({ title, children }: { title: ReactNode; children: ReactNode }) => (
    <section className="dk-card"><div className="dk-card-head"><h2>{title}</h2></div>{children}</section>
);
