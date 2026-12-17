import { useEffect, useState } from 'react';
import { call } from '../bridge';

/**
 * Desktop notifications, the app's way (the website's ui/desktopNotify.ts asks the browser): the main process shows them
 * natively for new messages and notices (Settings › notifications, app.setNotify), so the window itself never asks the browser
 * for the permission. The same names as the site's module, so the pages that switch them keep working.
 */
const CHANGED = 'm3d:desktop-notify';
let known: boolean | null = null;

async function load() {
    try {
        known = Boolean((await call<{ notify: boolean }>('app.info')).notify);
    } catch { known = true; }
    window.dispatchEvent(new Event(CHANGED));
    return known;
}

export const desktopOn = (_me: string) => known !== false;

/** [on, toggle, blocked] (never blocked: they are the app's own) */
export function useDesktop(_me: string): [boolean, () => Promise<void>, boolean] {
    const [value, set] = useState(known !== false);
    useEffect(() => {
        const h = () => set(known !== false);
        window.addEventListener(CHANGED, h);
        if (known === null) void load(); else h();
        return () => window.removeEventListener(CHANGED, h);
    }, []);
    const toggle = async () => {
        known = Boolean(await call<boolean>('app.setNotify', !value));
        window.dispatchEvent(new Event(CHANGED));
    };
    return [value, toggle, false];
}

/** A notification from a page (a call ringing, someone knocking at a meeting): the main process shows it natively and
 *  flashes the taskbar when the window is not in front (app.alert); once per tag */
const alerted = new Set<string>();
export function showDesktop(title: string, body: string, tag: string, _onClick: () => void) {
    if (tag && alerted.has(tag)) return;
    if (tag) alerted.add(tag);
    if (alerted.size > 200) alerted.clear();
    void call('app.alert', title, body).catch(() => {});
}
