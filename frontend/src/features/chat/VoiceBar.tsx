// What stands in place of the message box while a voice message is recorded, and once it stopped and was not sent yet
import { useEffect, useRef, type RefObject } from 'react';
import { t } from '../../shared/i18n/i18n';
import { Ic } from '../../shared/ui/bits';
import { isFullVoice, recClock, VoiceNote, type useRecorder } from './extras';
import { dropVoice } from './store';
import { useFileUrl } from './useFileUrl';

export function RecordingBar({ rec, cancel }: { rec: ReturnType<typeof useRecorder>; cancel: RefObject<HTMLButtonElement | null> }) {
    return (
        <div className="ch-compose ch-recording" role="group" aria-label={t('chat.Composer.recording')}>
            <button ref={cancel} type="button" className="ch-attach" title={t('chat.Composer.cancelVoice')} aria-label={t('chat.Composer.cancelVoice')} onClick={rec.cancel}><Ic name="x" /></button>
            <span className="ch-rec-dot" aria-hidden="true" />
            <b className="ch-rec-time">{recClock(rec.ms)}</b>
            <span className="ch-rec-hint">{t('chat.Composer.recording')}</span>
            <button type="button" className="ch-send" aria-label={t('chat.Composer.sendVoice')} onClick={rec.send}>{t('chat.Composer.send')}</button>
        </div>
    );
}

/** A recording that stopped: it waits here until it is sent or dropped */
export function HeldBar({ id, held, onSend }: { id: string; held: { file: File; ms: number }; onSend: (file: File, ms: number) => void }) {
    const bar = useRef<HTMLDivElement>(null);
    // the recording bar went with the button that had the keyboard: on to its player
    // biome-ignore lint/correctness/useExhaustiveDependencies: once for each recording
    useEffect(() => { if (document.activeElement === document.body) bar.current?.querySelector('button')?.focus({ preventScroll: true }); }, [held.file]);
    return (
        <div className="ch-compose ch-held" role="group" aria-label={t('chat.Messages.voiceMessage')} ref={bar}>
            <HeldVoice key={held.file.name} file={held.file} ms={held.ms} />
            <span className="ch-rec-hint" role="status">{isFullVoice(held.ms) ? t('chat.Composer.voiceFull') : t('chat.Composer.voiceKept')}</span>
            <button type="button" className="btn" onClick={() => dropVoice(id)}>{t('chat.Messages.discard')}</button>
            <button type="button" className="ch-send" aria-label={t('chat.Composer.sendVoice')} onClick={() => { dropVoice(id); onSend(held.file, held.ms); }}>{t('chat.Composer.send')}</button>
        </div>
    );
}

/** A recording that waits, to listen to first */
function HeldVoice({ file, ms }: { file: File; ms: number }) {
    const url = useFileUrl(file);
    return url ? <VoiceNote href={url} ms={ms} /> : null;
}
