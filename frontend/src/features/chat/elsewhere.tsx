import { t } from '../../shared/i18n/i18n';
import { w } from '../../shared/i18n/words';
import { chatPath, go } from '../../app/router';
import { toast } from '../../shared/ui/overlay';
import { set } from './state';

/** What the chat has to say, and how it is reached, while another chat or another screen is shown */

/** The chat screen while it is shown: how it opens a conversation */
let screen: ((id: string) => void) | null = null;
export function chatShown(open: typeof screen) {
    screen = open;
    set({ away: !open });
}
/** Without the site too when the chats are on the screen already; away: it is known to be out of reach, so it is not asked */
export const showChat = (id: string, away = false) => { if (screen) screen(id); else void go(chatPath(id), { away }); };

/** A message did not go: which chat, why, and the way there */
export function tellNotSent(id: string, title: string, why: string) {
    toast.error(
        <>
            {title ? t('chat.store.notSentTo', { title, why }) : t('chat.Messages.notSentWhy', { why })}{' '}
            <button type="button" className="btn btn-small" onClick={() => showChat(id)}>{w().openChat}</button>
        </>
    );
}
