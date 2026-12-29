import { ApiError } from '../../shared/lib/api';
import { sentence } from '../../shared/lib/errorText';
import { fmtBytes } from '../../shared/lib/format';
import { t } from '../../shared/i18n/i18n';
import { said, w } from '../../shared/i18n/words';
import { state } from './state';

const actionFailed = () => t('chat.store.theActionFailedTryAgain');
export const loadFailed = () => t('chat.store.couldNotLoadContactsTry');

/** (message: the site's words, or the message itself in an answer that went well) */
type Failure = { status?: number; code?: string; message?: unknown; error?: string; zh?: string; en?: string; hint?: { zh?: string; en?: string } | null };
/** The file of a message cannot be read any more: it was moved or deleted, or picked so long ago that it has to be picked again */
export const fileGone = (e: Failure | null | undefined) => e?.code === 'no-file' || e?.code === 'not-granted';

/** Why a message did not go, in the reader's words: about its file, the connection, the site's own reason, or what to do next */
export function sendError(status: number, e: Failure | null) {
    if (e?.code === 'unknown-channel') return w().fileNeedsUpdate;
    if (fileGone(e)) return t('chat.store.fileCannotBeRead');
    if (status === 0) return t('chat.store.noConnection');
    const site = e?.error || (typeof e?.message === 'string' ? e.message : '');
    const words = knownError(site);
    if (words) return words;
    // the site's words are in the reader's language already; the main process says it in both
    return said(e) || errorText(site);
}

/** The server's error code in the reader's language; data: the rest of its answer (max: a size limit in bytes) */
export function errorText(code: string, data?: unknown) {
    return knownError(code, data) || (code && !/^([a-z ]+|\d+)$/.test(code) ? code : actionFailed());
}

function knownError(code: string, data?: unknown) {
    const max = Number((data as { max?: unknown } | null)?.max) || 0;
    if (code === 'file too large') return t('chat.store.fileTooLargeMax', { size: fmtBytes(max || state().maxFile, { trim: true }) });
    if (code === 'daily file quota') return t('chat.store.dailyFileQuota', { size: max ? fmtBytes(max, { trim: true }) : '' });
    const known: Record<string, string> = {
        'not found': t('chat.store.thisConversationIsGoneOr'),
        'not allowed': t('chat.store.youAreNotAllowedTo'),
        'person not found': t('chat.store.thatPersonCouldNotBe'),
        empty: t('chat.store.typeAMessageOrChoose'),
        'too many messages': t('chat.store.youAreSendingTooFast'),
        'too many searches': t('chat.store.tooManySearches'),
        'too many': t('chat.store.tooManyTries'),
        'too many tries': t('chat.store.tooManyTries'),
        'send failed': t('chat.store.theServerCouldNotSave'),
        'upload failed': t('chat.store.theFileUploadFailedTry')
    };
    return Object.hasOwn(known, code) ? known[code] : '';
}

// A 401 needs nothing here: the main process has signed out already and says 'signed-out'; the window then draws the sign-in
export function reason(err: unknown) {
    if (err instanceof ApiError) return errorText(err.message, err.data);
    const e = (err && typeof err === 'object' ? err : {}) as Failure;
    // no answer at all: status 0 from the main process, "Failed to fetch" from the window's own calls
    if (e.status === 0 || (err instanceof TypeError && /fetch|network/i.test(err.message))) return t('chat.store.noConnection');
    const site = typeof e.message === 'string' ? e.message : '';
    return knownError(site) || said(e) || sentence(site) || actionFailed();
}
