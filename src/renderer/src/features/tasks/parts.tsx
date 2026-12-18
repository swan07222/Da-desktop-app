import { useEffect, useRef, type ReactNode } from 'react';
import { t } from '../../shared/i18n/i18n';
import { fmtTime } from '../../shared/lib/format';
import { cx } from '../../shared/ui/bits';

export type Head = {
    org: { id: string; name: string };
    tabs: { key: string; href: string; label: string; n: number }[];
    summary: { approved: number; total: number; review: number; totalSec: number; nextDue: string; hasTest: boolean };
};

export const dayOf = (t: string | number) => fmtTime(t).split(' ')[0];

/** Text with <b>, <span> and <br> in it (our own texts only) */
function rich(text: string): ReactNode {
    return text.replace(/&amp;/g, '&').split(/(<b>.*?<\/b>|<span>.*?<\/span>|<br>)/).map((p, i) => {
        if (p === '<br>') return <br key={i} />;
        const m = /^<(b|span)>(.*)<\/\1>$/.exec(p);
        return m ? (m[1] === 'b' ? <b key={i}>{m[2]}</b> : <span key={i}>{m[2]}</span>) : p;
    });
}
/** Text with <b>/<br> for a key */
export const H = (key: string, vars?: Record<string, unknown>) => rich(t(key, vars));

export function Tabs({ tabs, tab }: Head & { tab: string }) {
    const bar = useRef<HTMLElement>(null);
    // on a phone the bar scrolls: the current tab must be visible
    // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls the active tab into view when the tab changes (a trigger)
    useEffect(() => {
        const on = bar.current?.querySelector<HTMLElement>('.is-active');
        if (on && bar.current!.scrollWidth > bar.current!.clientWidth) bar.current!.scrollLeft = Math.max(0, on.offsetLeft - bar.current!.offsetLeft - 16);
    }, [tab]);
    const label: Record<string, string> = { todo: t('common.toDo'), fix: t('common.needsFix'), review: t('common.inReview'), approved: t('common.approved2'), final: t('common.clientApproved') };
    return (
        <nav className="wk-tabs" ref={bar} aria-label={t('workbench.parts.taskStatus')}>
            {tabs.map((x) => (
                <a key={x.key} className={cx('wk-tab', tab === x.key && 'is-active', x.key === 'fix' && x.n > 0 && 'is-alert')} href={x.href} aria-current={tab === x.key ? 'page' : undefined}>
                    {label[x.key] ?? x.label} <span className="wk-count">{x.n}</span>
                </a>
            ))}
        </nav>
    );
}

/** The errors of a ZIP come as "summary | problem | problem" */
export function WorkError({ text }: { text: string }) {
    if (!text) return null;
    const [first, ...rest] = text.split(' | ');
    return (
        <div className="flash bad" role="alert">
            {rest.length ? <><strong>{first}</strong><ul>{rest.map((p, i) => <li key={i}>{p}</li>)}</ul></> : text}
        </div>
    );
}
