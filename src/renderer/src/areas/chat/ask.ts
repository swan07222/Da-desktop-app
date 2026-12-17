import { ApiError, postJson } from '../../core/api';
import { t } from '../../core/i18n';
import { go } from '../../core/router';
import { toast } from '../../ui/overlay';
import type { Shot } from './store';

const ATTACH = 'm3d.chat.attach';

/**
 * "Ask about this shot": the server finds who to ask and opens the direct chat; the chat page opens on it
 * with the shot already attached in the message box.
 */
export async function askAboutShot(shotId: string) {
    try {
        const d = await postJson<{ id: string; shot: Shot | null }>('/chat/api/ask-about-shot', { shotId });
        if (d.shot) { try { sessionStorage.setItem(ATTACH, JSON.stringify({ conv: d.id, shot: d.shot })); } catch { /* no shot attached */ } }
        void go(`/chat/c/${d.id}`);
    } catch (err) {
        // the app: a sign-in that ran out signs the window out (the main process says 'signed-out'); nothing to open here
        if (err instanceof ApiError && err.status === 401) return;
        toast.error(err instanceof ApiError && err.message && !/^\d+$/.test(err.message) ? err.message : t('chat.store.theActionFailedTryAgain'));
    }
}
