import { call } from '../bridge';
import { errorText } from '../desk/errorText';
import { toast } from '../ui/overlay';

/**
 * Downloads (the site's core/downloads.ts gives them to the browser): here the main process saves them (site.download, any
 * same-site file address) and they show in the transfer dock. name: the file name when the site does not give one.
 */
export function startDownload(href: string, name = '') {
    const u = new URL(href, location.href);
    if (u.origin !== location.origin) { void call('app.openExternal', u.href).catch(() => {}); return; }
    const last = (() => { try { return decodeURIComponent(u.pathname.split('/').pop() || ''); } catch { return ''; } })();
    void call<{ id?: string; cancelled?: boolean }>('site.download', u.pathname + u.search, name || last)
        .catch((e) => toast.error(errorText(e)));
}
