import { useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../../shared/i18n/i18n';
import { cx } from '../../shared/ui/bits';
import { CAPTIONS_GRACE_MS, captionsNote } from './callRules';
import { useCalls } from './callStore';
import type { Caption, CallPerson, Lang } from './callTypes';

/** Captions of the call I'm in, read from the store here: a new line re-renders this panel only */
export function LiveCaptions(p: Omit<Parameters<typeof Captions>[0], 'captions'>) {
    const captions = useCalls((x) => x.captions);
    return <Captions captions={captions} {...p} />;
}

/** Captions: newest at the bottom; each line in the reader's language (the translation), the speaker's own words beneath */
function Captions({ captions, people, lang, live, className }: { captions: Caption[]; people: CallPerson[]; lang: Lang; live: boolean; className?: string }) {
    const box = useRef<HTMLDivElement>(null);
    // shown while captions are on: after a while with no captions worker and no line, say none will come
    const [shownAt] = useState(() => Date.now());
    const [now, setNow] = useState(shownAt);
    useEffect(() => {
        if (live || captions.length) return;
        const id = setTimeout(() => setNow(Date.now()), CAPTIONS_GRACE_MS - (Date.now() - shownAt) + 50);
        return () => clearTimeout(id);
    }, [live, captions.length, shownAt]);
    const note = captionsNote(captions.length, live, now - shownAt);
    // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls down when new captions arrive (a trigger, not read)
    useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight }); }, [captions]);
    const names = useMemo(() => new Map(people.map((p) => [p.id, p.name])), [people]);
    return (
        <div className={cx('call-captions', className)} ref={box} aria-live="polite">
            {note === 'waiting' && <p className="call-captions-none">{t('calls.captionsWaitingIn', { lang: t(lang === 'en' ? 'calls.langEn' : 'calls.langZh') })}</p>}
            {note === 'noService' && <p className="call-captions-none is-bad" role="status">{t('calls.captionsNoService')}</p>}
            {captions.map((c) => {
                const mine = c.lang === lang;
                const main = mine || !c.translation ? c.text : c.translation;
                return (
                    <p key={c.key} className={cx('call-caption', !c.final && 'is-partial')}>
                        <b>{names.get(c.speaker) || '—'}</b>
                        <span>{main}</span>
                        {!mine && c.translation && <small>{c.text}</small>}
                    </p>
                );
            })}
        </div>
    );
}
