import type { KeyboardEvent } from 'react';

/** Move within a tab list using the same action as a pointer click. */
export function tabKeys(e: KeyboardEvent<HTMLElement>) {
    const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="tab"]:not(:disabled)'));
    const i = tabs.findIndex((tab) => tab === e.target);
    if (i < 0) return;
    const next = {
        ArrowRight: tabs[(i + 1) % tabs.length], ArrowLeft: tabs[(i + tabs.length - 1) % tabs.length],
        Home: tabs[0], End: tabs[tabs.length - 1]
    }[e.key];
    if (!next) return;
    e.preventDefault();
    next.focus();
    next.click();
}
