import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { useShared } from '../lib/hooks';
import { cssUrl } from '../lib/path';
import { wasQuiet } from '../../app/router';
import type { Person } from '../lib/types';
import { toast } from './overlay';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export type LinkTab = { key: string; href: string; text: ReactNode; n?: ReactNode };

export const Ic = ({ name, className }: { name: string; className?: string }) => <span className={cx('ic', `ic-${name}`, className)} aria-hidden="true" />;

/** The window's one icon-only button: an icon (default the cross) and the words a screen reader says. Close buttons everywhere use it. */
export function IconButton({ label, icon = 'x', className, ...rest }: { label: string; icon?: string } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'children'>) {
    return <button type="button" {...rest} className={cx('btn btn-quiet btn-small btn-icon', className)} aria-label={label} title={label}><Ic name={icon} /></button>;
}

export function Avatar({ person, className = 'acct-av' }: { person: Pick<Person, 'initials' | 'photo'> | null; className?: string }) {
    const photo = cssUrl(person?.photo);
    return <span className={cx(className, photo && 'has-img')} aria-hidden="true" style={photo ? { backgroundImage: photo } : undefined}>{photo ? '' : person?.initials ?? '?'}</span>;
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

/** Needs attention: only what is not zero (red = a problem, blue = waiting for you) */
export type Need = { n: number; text: string; href: string; tone: 'red' | 'blue' };
