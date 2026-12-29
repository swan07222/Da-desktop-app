import type { ReactNode } from 'react';
import { cx } from '../../shared/ui/bits';
import { Shell } from './Shell';

/** The frame of a screen: the rail, its heading (lead: a line under it, or several of its own) and its buttons on the right */
export function Page({ title, lead, actions, className, children }: { title: string; lead?: ReactNode; actions?: ReactNode; className?: string; children: ReactNode }) {
    return (
        <Shell>
            <main id="main" className={cx('dk-main', className)}>
                <header className="dk-head">
                    <div>
                        <h1>{title}</h1>
                        {typeof lead === 'string' ? <p className="dk-note">{lead}</p> : lead}
                    </div>
                    {actions && <div className="dk-actions">{actions}</div>}
                </header>
                {children}
            </main>
        </Shell>
    );
}
