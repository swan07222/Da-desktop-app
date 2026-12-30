// How many of a group have read a message, and the list of who
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../../shared/i18n/i18n';
import { cx } from '../../shared/ui/bits';
import { Face } from './parts';
import type { Member } from './types';

/** Group: who of the other members has read one's own message, and how many could have (kept per message, so the memoised bubble keeps still) */
export type Readers = { count: number; total: number; people: Pick<Member, 'id' | 'name' | 'photo'>[] };

const GAP = 6;

/** Group: "✓ 2 read" on one's own message. The mouse on it, a tap or Enter opens the list of who has read it, in the look of the account menu */
export function ReadCount({ r }: { r: Readers }) {
    const [open, setOpen] = useState(false);
    const button = useRef<HTMLButtonElement>(null);
    const list = useRef<HTMLDivElement>(null);
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
    const mouse = useRef(false);
    const soon = (to: boolean, ms: number) => { clearTimeout(timer.current); timer.current = setTimeout(() => setOpen(to), ms); };
    useEffect(() => () => clearTimeout(timer.current), []);
    // On the page itself, not in the bubble: the pane of the messages would cut it off. Below the number, so the message stays in view; above when there is no room
    // biome-ignore lint/correctness/useExhaustiveDependencies: placed again when more people have read it (r)
    useLayoutEffect(() => {
        if (!open || !button.current || !list.current) return;
        const at = button.current.getBoundingClientRect();
        const { width, height } = list.current.getBoundingClientRect();
        const below = at.bottom + GAP;
        list.current.style.left = `${Math.max(GAP, Math.min(at.right - width, innerWidth - GAP - width))}px`;
        list.current.style.top = `${Math.max(GAP, below + height <= innerHeight - GAP ? below : at.top - GAP - height)}px`;
    }, [open, r]);
    useEffect(() => {
        if (!open) return;
        const inside = (e: Event) => e.target instanceof Node && (list.current?.contains(e.target) || button.current?.contains(e.target));
        const away = (e: Event) => { if (!inside(e)) setOpen(false); };
        const close = () => setOpen(false);
        const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
        document.addEventListener('pointerdown', away, true);
        document.addEventListener('scroll', away, true);
        document.addEventListener('keydown', key, true);
        window.addEventListener('resize', close);
        return () => {
            document.removeEventListener('pointerdown', away, true);
            document.removeEventListener('scroll', away, true);
            document.removeEventListener('keydown', key, true);
            window.removeEventListener('resize', close);
        };
    }, [open]);
    if (!r.count) return <span className="ch-state ch-tick ch-readers" role="img" aria-label={t('chat.Messages.readByNone')}><span aria-hidden="true">✓</span></span>;
    const all = r.count === r.total;
    const hover = {
        onPointerEnter: (e: PointerEvent) => { if (e.pointerType === 'mouse') { mouse.current = true; soon(true, 120); } },
        onPointerLeave: (e: PointerEvent) => { if (e.pointerType === 'mouse') { mouse.current = false; soon(false, 200); } }
    };
    return (
        <>
            <button ref={button} type="button" className={cx('ch-state ch-tick ch-readers is-read', all && 'is-all')} aria-expanded={open} {...hover}
                aria-label={t('chat.Messages.readBy', { names: r.people.map((p) => p.name).join(', ') })}
                onClick={() => { clearTimeout(timer.current); setOpen(mouse.current || !open); }} onBlur={() => { if (!mouse.current) setOpen(false); }}>
                <span aria-hidden="true">{all ? '✓✓' : '✓'}</span>
                <span className="ch-readers-n">{all ? t('chat.Messages.readAll') : t('chat.Messages.readCount', { n: r.count })}</span>
            </button>
            {open && createPortal(
                <div className="ch-readers-pop" ref={list} {...hover}>
                    <p>{t('chat.Messages.readCount', { n: r.count })}</p>
                    <ul>
                        {r.people.map((p) => <li key={p.id}><Face id={p.id} initials={p.name.slice(0, 1).toUpperCase()} photo={p.photo} className="ch-av is-sm" /><span>{p.name}</span></li>)}
                    </ul>
                </div>, document.body)}
        </>
    );
}
