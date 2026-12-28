import { hookChatEvents, loadThreads } from './conversations';
import { dropOldDrafts, loadDrafts } from './drafts';
import { savedPins } from './pins';
import { dropHeard } from './gone';
import { me, resetChat, set, setAccount } from './state';
import { loadUnsent } from './unsent';
import { hookResend, resend } from './resend';

/** The chat's state and what can be done with it, for the screens: each part is in its own file, all of it is taken from here */
export type { Conv, Last, Member, Msg, Pending, Reaction, ReadMark, Reply, Shot, ShotPreview } from './types';
export { chatState, useChat } from './state';
export { loadFailed, reason } from './errors';
export { togglePin } from './pins';
export { addFiles, attachShot, cancelEdit, cancelReply, detachShot, filesOf, hookDrafts, MAX_SHOTS, removeFile, setDraft, stageFile, startEdit, startReply, useDraft } from './drafts';
export {
    closeConv, firstUnread, focusShown, hideConv, isListed, leaveGroup, loadList, loadNewer, loadOlder, loadReplies, markRead, mentioned, openConv, poll, reopen, sayAtEnd, sayNotices,
    typingHint
} from './conversations';
export { chatShown, showChat } from './elsewhere';
export { deleteMsg, forwardMsg, reactMsg, REACTIONS, recallMsg, saveEdit } from './messageActions';
export { SHOT_CODE, wantShots } from './shotCards';
export { cancelPending, discardPending, editPending, pickAttachment, previewStudioShot, retry, send, sendFiles, sendStudioShot, sendTyping } from './sending';
export { unsentWords, waitingIn, waitsWith } from './unsent';
export { dropVoice, holdVoice, micPress } from './voices';

/** The chat page is shown for this account (from a layout effect, before paint): another account's chats are dropped */
export function start(account: string) {
    hookChatEvents();
    hookResend();
    if (me === account) return;
    if (me) resetChat();
    setAccount(account);
    dropOldDrafts();
    set({ pins: savedPins() });
    void loadDrafts();
    // the chats of messages that did not go are read, so one that arrived after all is not called unsent; the others go again
    void loadUnsent().then((ids) => { ids.forEach(dropHeard); return loadThreads(ids); }).then(resend);
}
