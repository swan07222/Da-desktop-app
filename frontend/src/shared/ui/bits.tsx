import { useEffect, useRef, type ButtonHTMLAttributes, type CSSProperties } from 'react';
import { useShared } from '../lib/hooks';
import { usePicture } from '../lib/live';
import { pictureUrl } from '../lib/path';
import { wasQuiet } from '../../app/router';
import type { Person } from '../lib/types';
import { toast } from './overlay';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export const Ic = ({ name, className }: { name: string; className?: string }) => <span className={cx('ic', `ic-${name}`, className)} aria-hidden="true" />;

/** A count that waits for the person: one look everywhere (css/base.css .n-badge), nothing when it is 0. title: what is counted */
export const Badge = ({ n, title }: { n: number; title?: string }) => (n > 0 ? <span className="n-badge" title={title}>{n > 99 ? '99+' : n}</span> : null);

/** The window's one icon-only button: an icon (default the cross) and the words a screen reader says. Close buttons everywhere use it. */
export function IconButton({ label, icon = 'x', className, ...rest }: { label: string; icon?: string } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'children'>) {
    return <button type="button" {...rest} className={cx('btn btn-quiet btn-small btn-icon', className)} aria-label={label} title={label}><Ic name={icon} /></button>;
}

/** A person's circle: the photo, or the initials when there is none or it did not come */
export function Avatar({ person, className = 'acct-av', style }: { person: Pick<Person, 'initials' | 'photo'> | null; className?: string; style?: CSSProperties }) {
    const src = pictureUrl(person?.photo);
    const { gone, lost } = usePicture(src);
    const photo = Boolean(src) && !gone;
    return <span className={cx(className, photo && 'has-img')} style={style} aria-hidden="true">{photo ? <img src={src} alt="" onError={lost} /> : person?.initials ?? '?'}</span>;
}

/**
 * What the site answered to a form of this page. Said in a toast, once for each answer: the row it is about can be far down the
 * list, or a dialog may cover the page
 */
export function Flash({ ok, err }: { ok?: string | null; err?: string | null }) {
    const said = useRef('');
    const page = useShared(); // new with every answer of the server: the same words twice are said twice
    // biome-ignore lint/correctness/useExhaustiveDependencies: says the words when a page (page) arrives
    useEffect(() => {
        const text = err || ok || '';
        // (a background refresh does not say them again)
        if (!(wasQuiet() && text === said.current)) { if (err) toast.error(err); else toast(ok); }
        said.current = text;
        // they belong to this one time: not again after a refresh
        const u = new URL(location.href);
        const before = u.search;
        for (const k of ['msg', 'err', 'ms', 'es', 'ok', 'error', 'undo']) u.searchParams.delete(k);
        if (u.search !== before) history.replaceState(history.state, '', u);
    }, [ok, err, page]);
    return null;
}
