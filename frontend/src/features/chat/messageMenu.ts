/** Keep the actions inside the scrollable conversation, even for a wide outgoing bubble. */
export function menuPosition(panel: DOMRect, anchor: DOMRect, width: number, height: number) {
    const above = anchor.top - panel.top - 6;
    const below = panel.bottom - anchor.bottom - 6;
    const up = above >= height || above >= below;
    const left = Math.max(panel.left + 4, Math.min(anchor.right - width, panel.right - width - 4));
    return { left: left - anchor.left, up, maxHeight: Math.max(0, up ? above : below) };
}

export function placeMessageMenu(menu: HTMLDivElement | null) {
    const panel = menu?.closest('.ch-msgs');
    const anchor = menu?.parentElement;
    if (!menu || !panel || !anchor) return;
    const place = () => {
        const bounds = panel.getBoundingClientRect();
        menu.style.maxWidth = `${panel.clientWidth - 8}px`;
        const pos = menuPosition(bounds, anchor.getBoundingClientRect(), menu.offsetWidth, menu.scrollHeight + 2);
        Object.assign(menu.style, {
            left: `${pos.left}px`, maxHeight: `${pos.maxHeight}px`,
            top: pos.up ? 'auto' : 'calc(100% + 2px)', bottom: pos.up ? 'calc(100% + 2px)' : 'auto'
        });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    return () => observer.disconnect();
}
