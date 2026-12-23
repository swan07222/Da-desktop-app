import type { ReactNode } from 'react';
import { t } from '../i18n/i18n';
import { Ic } from './bits';

export function Loading({ children }: { children?: ReactNode }) {
    return <div className="dk-loading" role="status">{children || t('core.App.loading')}</div>;
}

export function EmptyState({ icon, children }: { icon: string; children: ReactNode }) {
    return (
        <div className="dk-placeholder">
            <span className="dk-symbol"><Ic name={icon} /></span>
            <div>{children}</div>
        </div>
    );
}
