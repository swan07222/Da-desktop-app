import { call } from '../../shared/lib/bridge';

/**
 * Desktop notifications, the app's way (the website's ui/desktopNotify.ts asks the browser): the main process shows them
 * natively for new messages and notices (Settings › notifications, app.setNotify), so the window itself never asks the browser
 * for the permission. The same names as the site's module, so the pages that switch them keep working.
 */
/** A notification from a page (a call ringing, someone knocking at a meeting): the main process shows it natively and
 *  flashes the taskbar when the window is not in front (app.alert); once per tag */
const alerted = new Set<string>();
export function showDesktop(title: string, body: string, tag: string, _onClick: () => void) {
    if (tag && alerted.has(tag)) return;
    if (tag) alerted.add(tag);
    if (alerted.size > 200) alerted.clear();
    void call('app.alert', title, body).catch(() => {});
}
