// What waits above the message box to be sent with the words: files, and shots (attached, or offered for a code that was typed)
import { useEffect } from 'react';
import { t } from '../../shared/i18n/i18n';
import { cx, Ic, IconButton } from '../../shared/ui/bits';
import { attachShot, detachShot, filesOf, MAX_SHOTS, removeFile, SHOT_CODE, useChat, wantShots } from './store';
import type { Draft } from './types';
import { useFileUrl } from './useFileUrl';

export function DraftFiles({ id, draft, onRemoved }: { id: string; draft: Draft; onRemoved: () => void }) {
    return (
        <div className="ch-files-draft">
            {filesOf(draft).map((file, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the same file can be there twice; a row keeps nothing of its own
                <div className="ch-file-draft ch-attach-draft" key={`${i}:${file.name}`}>
                    {file instanceof File && file.type.startsWith('image/') ? <FileThumb file={file} /> : <Ic name="clip" />}<span>{file.name}</span>
                    <IconButton label={t('chat.Composer.removeAttachment')} onClick={() => { removeFile(id, i); onRemoved(); }} />
                </div>
            ))}
        </div>
    );
}

/** A pasted or picked picture, shown small before it is sent */
function FileThumb({ file }: { file: File }) {
    const url = useFileUrl(file);
    return url ? <img className="ch-attach-thumb" src={url} alt="" /> : null;
}

/** Shots attached, and "Attach shot T001" for a code typed of a shot this person may open; nothing while a message is changed */
export function DraftShots({ id, draft, editing }: { id: string; draft: Draft; editing: boolean }) {
    const codes = useChat((s) => s.codes[id]);
    const typed = [...new Set((draft.text.match(SHOT_CODE) || []).map((c) => c.toUpperCase()))].slice(0, 10);
    const typedKey = typed.join(',');
    // (typedKey stands for typed in the dependencies)
    // biome-ignore lint/correctness/useExhaustiveDependencies: typedKey stands for typed, which is a new array each render
    useEffect(() => { if (typed.length && !editing) wantShots(id, [], typed); }, [typedKey, id, editing]);
    if (editing) return null;
    const offers = typed.map((c) => codes?.[c]).filter((s) => s && !draft.shots.some((x) => x.id === s.id)).slice(0, 3);
    if (!draft.shots.length && !offers.length) return null;
    return (
        <div className="ch-shot-bar">
            {draft.shots.map((s) => (
                <span key={s.id} className={cx('ch-shot-chip is-attached', `is-${s.status}`)} title={`${s.projectTitle} · ${s.label}`}>
                    <i aria-hidden="true" />{s.code}
                    <button type="button" aria-label={t('chat.Composer.removeShot', { code: s.code })} onClick={() => detachShot(id, s.id)}><Ic name="x" /></button>
                </span>
            ))}
            {offers.map((s) => s && (
                <button key={s.id} type="button" className="ch-offer" disabled={draft.shots.length >= MAX_SHOTS} onClick={() => attachShot(id, s)} title={s.projectTitle}>
                    ＋ {t('chat.Composer.attachShot', { code: s.code })}
                </button>
            ))}
        </div>
    );
}
