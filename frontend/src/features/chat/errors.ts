import { ApiError } from '../../shared/lib/api';
import { fmtBytes } from '../../shared/lib/format';
import { t } from '../../shared/i18n/i18n';

export const tooBig = () => t('chat.store.fileTooLargeMax50');
const actionFailed = () => t('chat.store.theActionFailedTryAgain');
export const loadFailed = () => t('chat.store.couldNotLoadContactsTry');

/** The server's error code in the reader's language; data: the rest of its answer (max: a size limit in bytes) */
export function errorText(code: string, data?: unknown) {
    const max = Number((data as { max?: unknown } | null)?.max) || 0;
    if (code === 'file too large' && max) return t('chat.store.fileTooLargeMax', { size: fmtBytes(max, { trim: true }) });
    if (code === 'daily file quota') return t('chat.store.dailyFileQuota', { size: max ? fmtBytes(max, { trim: true }) : '' });
    const known: Record<string, string> = {
        'not found': t('chat.store.thisConversationIsGoneOr'),
        'not allowed': t('chat.store.youAreNotAllowedTo'),
        'person not found': t('chat.store.thatPersonCouldNotBe'),
        'file too large': tooBig(),
        empty: t('chat.store.typeAMessageOrChoose'),
        'too many messages': t('chat.store.youAreSendingTooFast'),
        'too many searches': t('chat.store.tooManySearches'),
        'send failed': t('chat.store.theServerCouldNotSave'),
        'upload failed': t('chat.store.theFileUploadFailedTry')
    };
    if (Object.hasOwn(known, code)) return known[code];
    return code && !/^([a-z ]+|\d+)$/.test(code) ? code : actionFailed();
}

// A 401 needs nothing here: the main process has signed out already and says 'signed-out'; the window then draws the sign-in
export function reason(err: unknown) {
    if (!(err instanceof ApiError)) return actionFailed();
    return errorText(err.message, err.data);
}
