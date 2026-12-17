// A small drop-down of actions: one button that opens a list. Closes on a click outside, on Escape and after a choice.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cx, Ic } from '../ui/bits';

export type MenuItem = { label: string; icon?: string; onClick: () => void; disabled?: boolean };

export function Menu({ label, icon, items, primary = false, align = 'left', title }: {
    label: ReactNode; icon?: string; items: MenuItem[]; primary?: boolean; align?: 'left' | 'right'; title?: string;
}) {
    const [open, setOpen] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!open) return;
        const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
        const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); box.current?.querySelector('button')?.focus(); } };
        document.addEventListener('mousedown', away);
        document.addEventListener('keydown', esc);
        return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
    }, [open]);
    return (
        <div className="dk-menu" ref={box}>
            <button type="button" className={cx('ac-btn', primary && 'is-primary')} aria-haspopup="menu" aria-expanded={open} title={title} onClick={() => setOpen(!open)}>
                {icon && <Ic name={icon} />}{label}
            </button>
            {open && (
                <div className={cx('dk-menu-list', align === 'right' && 'is-right')} role="menu">
                    {items.map((it) => (
                        <button key={it.label} type="button" role="menuitem" className="dk-menu-item" disabled={it.disabled}
                            onClick={() => { setOpen(false); it.onClick(); }}>
                            {it.icon && <Ic name={it.icon} />}{it.label}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
