import { useEffect, type RefObject } from 'react';

/**
 * The window's one way for a pop-up menu to behave. The menu is the element `box` holds: its trigger has aria-haspopup, its items
 * role="menuitem" (or menuitemradio, one of several to choose from). While open: focus goes to the first item; ↑ ↓ Home End move between items; Escape closes and gives focus back to the
 * trigger; Tab closes; a click outside closes.
 */
export function useMenuKeys(open: boolean, close: () => void, box: RefObject<HTMLElement | null>) {
    useEffect(() => {
        if (!open) return undefined;
        const items = () => Array.from(box.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? []);
        const trigger = () => box.current?.querySelector<HTMLElement>('[aria-haspopup]') ?? null;
        items()[0]?.focus();
        const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) close(); };
        const key = (e: KeyboardEvent) => {
            if (e.key === 'Escape') { e.preventDefault(); close(); trigger()?.focus(); return; }
            if (e.key === 'Tab') { close(); return; }
            const list = items();
            if (!list.length || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
            e.preventDefault();
            const at = list.indexOf(document.activeElement as HTMLElement);
            const next = e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : e.key === 'ArrowDown' ? (at + 1) % list.length : (at <= 0 ? list.length - 1 : at - 1);
            list[next]?.focus();
        };
        document.addEventListener('mousedown', away);
        document.addEventListener('keydown', key);
        return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', key); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);
}
