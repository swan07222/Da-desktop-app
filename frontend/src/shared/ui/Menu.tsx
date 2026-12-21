// A small drop-down of actions: one button that opens a list. Closes on a click outside, on Escape and after a choice.
import { useRef, useState, type ReactNode } from 'react';
import { cx, Ic } from './bits';
import { useMenuKeys } from './menuKeys';

export type MenuItem = { label: string; icon?: string; onClick: () => void; disabled?: boolean };

export function Menu({ label, icon, items, primary = false, align = 'left', title }: {
    label: ReactNode; icon?: string; items: MenuItem[]; primary?: boolean; align?: 'left' | 'right'; title?: string;
}) {
    const [open, setOpen] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    useMenuKeys(open, () => setOpen(false), box);
    return (
        <div className="dk-menu" ref={box}>
            <button type="button" className={cx('btn', primary && 'btn-primary')} aria-haspopup="menu" aria-expanded={open} title={title} onClick={() => setOpen(!open)}>
                {icon && <Ic name={icon} />}{label}
            </button>
            {open && (
                <div className={cx('dk-menu-list', align === 'right' && 'is-right')} role="menu">
                    {/* by place: two items may share a label (and the list does not reorder while open) */}
                    {items.map((it, i) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list while the menu is open
                        <button key={i} type="button" role="menuitem" className="dk-menu-item" disabled={it.disabled}
                            onClick={() => { setOpen(false); it.onClick(); }}>
                            {it.icon && <Ic name={it.icon} />}{it.label}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
