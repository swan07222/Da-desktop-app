import { hookChatEvents } from './conversations';
import { loadDrafts } from './drafts';
import { savedPins } from './pins';
import { me, resetChat, set, setAccount } from './state';

/** The chat's state and what can be done with it, for the screens: each part is in its own file, all of it is taken from here */
export type { Conv, Last, Member, Msg, Pending, Reaction, ReadMark, Reply, Shot } from './types';
export { chatState, useChat } from './state';
export { loadFailed, reason } from './errors';
export { togglePin } from './pins';
export { attachShot, cancelEdit, cancelReply, detachShot, hookDrafts, MAX_SHOTS, setDraft, stageFile, startEdit, startReply, useDraft } from './drafts';
export {
    closeConv, hideConv, isListed, leaveGroup, loadList, loadNewer, loadOlder, loadReplies, markRead, mentioned, openConv, poll, reopen, typingHint
} from './conversations';
export { forwardMsg, reactMsg, REACTIONS, recallMsg, refreshMsg, saveEdit } from './messageActions';
export { SHOT_CODE, wantShots } from './shotCards';
export { cancelPending, discardPending, editPending, pickAttachment, previewStudioShot, retry, send, sendBy, sendTyping, type ShotPreview } from './sending';

/** The chat page is shown for this account (from a layout effect, before paint): another account's chats are dropped */
export function start(account: string) {
    hookChatEvents();
    if (me === account) return;
    if (me) resetChat();
    setAccount(account);
    set({ pins: savedPins() });
    void loadDrafts();
}
