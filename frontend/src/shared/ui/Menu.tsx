// A small drop-down of actions: one button that opens a list. Closes on a click outside, on Escape and after a choice. Near the bottom
// of the window it opens upward. The window's one kind of action menu: a row's ⋯, a page's ⋯, "Add shots"
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { cx, Ic } from './bits';
import { useMenuKeys } from './menuKeys';

/** danger: cannot be taken back, or costs something; title: why it is off, or what it does */
export type MenuItem = { label: string; icon?: string; onClick: () => void; disabled?: boolean; title?: string; danger?: boolean };

/** onOpen: someone opens it, so what its items depend on can be asked for again (they may change while it is open) */
export function Menu({ label, icon, items, primary = false, align = 'left', title, className, onOpen }: {
    label: ReactNode; icon?: string; items: (MenuItem | false | null | undefined | '')[]; primary?: boolean; align?: 'left' | 'right'; title?: string; className?: string; onOpen?: () => void;
}) {
    const [open, setOpen] = useState(false);
    const [up, setUp] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    useMenuKeys(open, () => setOpen(false), box);
    useLayoutEffect(() => {
        const list = box.current?.querySelector('[role="menu"]');
        if (!open || !list || !box.current) { setUp(false); return; }
        const need = list.getBoundingClientRect().height + 8;
        const at = box.current.getBoundingClientRect();
        setUp(need > innerHeight - at.bottom && at.top > need);
    }, [open]);
    const shown = items.filter((it): it is MenuItem => Boolean(it));
    return (
        <div className={cx('dk-menu', className)} ref={box}>
            <button type="button" className={cx('btn', primary && 'btn-primary')} aria-haspopup="menu" aria-expanded={open} title={title}
                aria-label={title && typeof label === 'string' && label.length < 2 ? title : undefined} onClick={() => { if (!open) onOpen?.(); setOpen(!open); }}>
                {icon && <Ic name={icon} />}{label}
            </button>
            {open && (
                <div className={cx('dk-menu-list', align === 'right' && 'is-right', up && 'is-up')} role="menu">
                    {/* by place: two items may share a label (and the list does not reorder while open) */}
                    {shown.map((it, i) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list while the menu is open
                        <button key={i} type="button" role="menuitem" className={cx('dk-menu-item', it.danger && 'is-danger')} disabled={it.disabled} title={it.title}
                            onClick={() => { setOpen(false); it.onClick(); }}>
                            <span className={cx('ic', it.icon && `ic-${it.icon}`)} aria-hidden="true" />{it.label}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
