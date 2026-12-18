import { Fragment, useEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import { t } from '../core/i18n';
import { useShared } from '../core/hooks';
import { wasQuiet } from '../core/router';
import type { Paged, Person } from '../core/types';
import { toast } from './overlay';

/** t with elements for the {names} */
export function ttx(key: string, vars: Record<string, ReactNode>): ReactNode {
    return t(key).split(/(\{\w+\})/).map((part, i) => {
        const key = /^\{(\w+)\}$/.exec(part)?.[1];
        return <Fragment key={i}>{key && key in vars ? vars[key] : part}</Fragment>;
    });
}

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export type LinkTab = { key: string; href: string; text: ReactNode; n?: ReactNode };
/**
 * Filter tabs that are links (rv-tabs, or rp-tabs with cls 'rp'): the current one marked active. A tab given n (even
 * undefined) shows it bold after its text.
 */
export function LinkTabs({ label, current, items, cls = 'rv' }: { label: string; current: string; items: LinkTab[]; cls?: string }) {
    return (
        <nav className={`${cls}-tabs`} aria-label={label}>
            {items.map((x) => <a key={x.key} className={cx(`${cls}-tab`, current === x.key && 'active')} href={x.href} aria-current={current === x.key ? 'page' : undefined}>{x.text}{'n' in x && <> <b>{x.n}</b></>}</a>)}
        </nav>
    );
}

export const Ic = ({ name, className }: { name: string; className?: string }) => <span className={cx('ic', `ic-${name}`, className)} aria-hidden="true" />;

/** The window's one icon-only button: an icon (default the cross) and the words a screen reader says. Close buttons everywhere use it. */
export function IconButton({ label, icon = 'x', className, ...rest }: { label: string; icon?: string } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'children'>) {
    return <button type="button" {...rest} className={cx('btn btn-quiet btn-small btn-icon', className)} aria-label={label} title={label}><Ic name={icon} /></button>;
}

export function Avatar({ person, className = 'acct-av' }: { person: Pick<Person, 'initials' | 'photo'> | null; className?: string }) {
    const photo = person?.photo;
    return <span className={cx(className, photo && 'has-img')} aria-hidden="true" style={photo ? { backgroundImage: `url('${photo}')` } : undefined}>{photo ? '' : person?.initials ?? '?'}</span>;
}

/** The note after an action becomes a toast (once per page), the error stays where the person is looking. */
export function Flash({ ok, err, action, className = 'flash' }: { ok?: string | null; err?: string | null; action?: ReactNode; className?: string }) {
    const last = useRef(ok);
    const [kept, setKept] = useState(err || '');
    const page = useShared(); // new with every answer of the server: the same note twice is shown twice
    const box = useRef<HTMLDivElement>(null);
    // biome-ignore lint/correctness/useExhaustiveDependencies: says the message when a page (page) arrives; action is a new element each render
    useEffect(() => {
        if (ok && !(wasQuiet() && ok === last.current)) toast(ok, action); // a background refresh does not say it again
        last.current = ok;
        if (ok || err) setKept(err || ''); // an error stays when the page refreshes itself
        // the page does not jump to it, so one above or below the screen is also said where it is seen
        const at = err && !wasQuiet() ? box.current?.getBoundingClientRect() : undefined;
        if (at && (at.bottom < 80 || at.top > window.innerHeight)) toast.error(err);
        // the note belongs to this one time: not again after a refresh
        const u = new URL(location.href);
        const before = u.search;
        for (const k of ['msg', 'err', 'ms', 'es', 'ok', 'error', 'undo']) u.searchParams.delete(k);
        if (u.search !== before) history.replaceState(history.state, '', u);
    }, [ok, err, page]);
    return err || kept ? <div ref={box} className={cx(className, 'bad')} role="alert">{err || kept}</div> : null;
}

export function Pager({ p, href, all }: { p: Paged; href: string; all?: boolean }) {
    if (p.pages <= 1) return null;
    const to = (n: number | string) => `${href}${/[?]$/.test(href) ? '' : '&'}page=${n}`;
    return (
        <nav className="pager" aria-label={t('ui.bits.pages')}>
            <span>{t('ui.bits.of', { from: p.from, to: p.to, total: p.total })}</span>
            {p.page > 1 && <a href={to(p.page - 1)} rel="prev">{t('ui.bits.previous')}</a>}
            {p.page < p.pages && <a href={to(p.page + 1)} rel="next">{t('ui.bits.next')}</a>}
            {all && <a href={to('all')} title={t('ui.bits.searchAndFiltersLookAt')}>{t('ui.bits.showAll')}</a>}
        </nav>
    );
}

/** Needs attention: only what is not zero (red = a problem, blue = waiting for you) */
export type Need = { n: number; text: string; href: string; tone: 'red' | 'blue' };
export function Attention({ items }: { items: Need[] }) {
    const due = items.filter((i) => i.n > 0);
    return (
        <p className="need-line">
            <span className="need-label">{t('ui.bits.needsYou')}</span>
            {!due.length && <span className="need-none">{t('ui.bits.nothingRightNow')}</span>}
            {due.map((i, k) => (
                <Fragment key={i.href + i.text}>
                    {k > 0 && <span className="need-sep" aria-hidden="true">·</span>}
                    <a className={`is-${i.tone}`} href={i.href}><b>{i.n}</b>{i.text}</a>
                </Fragment>
            ))}
        </p>
    );
}

/** A "select all" box: ticked when all of total are picked (n), a dash when only some are */
export function TriCheck({ n, total, onPickAll, ...rest }: { n: number; total: number; onPickAll: (on: boolean) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'checked' | 'onChange'>) {
    const box = useRef<HTMLInputElement>(null);
    const some = n > 0 && n < total;
    useEffect(() => { if (box.current) box.current.indeterminate = some; }, [some]);
    return <input ref={box} type="checkbox" checked={total > 0 && n === total} onChange={(e) => onPickAll(e.target.checked)} {...rest} />;
}

/** A number cell in a table row (role="cell"); zero is shown faint, otherwise with tone */
export const Num = ({ n, tone }: { n: number; tone?: string }) => <span role="cell" className={cx('pl-num', n ? tone : 'is-zero')}>{n}</span>;
