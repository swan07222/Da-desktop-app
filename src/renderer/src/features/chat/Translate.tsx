// One-click translation of a chat message (main process chat.translate → the site's translator), and the "always translate"
// setting (Settings): messages not in my language are translated as they appear. The original stays; the translation is under it.
import { useEffect, useRef, useState } from 'react';
import { call } from '../../shared/lib/bridge';
import { getLang } from '../../shared/i18n/i18n';
import { createStore, useStore } from '../../shared/lib/store';
import { Ic } from '../../shared/ui/bits';
import { said, w } from '../../shared/i18n/words';
import { useMounted } from '../../shared/lib/hooks';
import { isForeign, lru } from './foreign';

const KEY = 'm3d.chat.autoTranslate';
const read = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
export const autoTranslate = createStore<boolean>(read());
export function setAutoTranslate(on: boolean) {
    try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* private */ }
    autoTranslate.set(on);
}

/** The text is in the other language than mine (foreign.ts) */
const foreign = (text: string) => isForeign(text, getLang());
// the last translations (a long day of chats does not keep them all)
const cache = lru<string>(500);

export function Translate({ conv, seq, text }: { conv: string; seq: number; text: string }) {
    const auto = useStore(autoTranslate);
    // the text is part of the key: an edited message is translated again, not shown with the old translation
    const key = `${conv}:${seq}:${getLang()}:${text}`;
    const [out, setOut] = useState(cache.get(key) || '');
    useEffect(() => { setOut(cache.get(key) || ''); setErr(''); }, [key]);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    // the text shown now: an answer for an older text (edited meanwhile) is kept for that text, not shown for this one
    const current = useRef(key);
    current.current = key;
    const alive = useMounted();
    const run = async () => {
        if (busy || cache.get(key)) return;
        const asked = key;
        setBusy(true);
        setErr('');
        try {
            const r = await call<{ text?: string; data?: { text?: string } }>('chat.translate', conv, seq, getLang());
            const t = r?.text ?? r?.data?.text ?? '';
            cache.set(asked, t);
            if (alive() && current.current === asked) setOut(t);
        } catch (e) {
            if (alive() && current.current === asked) setErr(said(e as { zh?: string; en?: string }) || w().translateFailed);
        } finally { if (alive()) setBusy(false); }
    };
    // biome-ignore lint/correctness/useExhaustiveDependencies: once per message, when the setting is on
    useEffect(() => { if (auto && text && foreign(text)) void run(); }, [auto, key]);
    if (!text) return null;
    if (out) return <div className="dk-translated" lang={getLang()}><Ic name="translate" />{out}</div>;
    return (
        <button type="button" className="dk-translate" disabled={busy} onClick={() => void run()} title={err || undefined}>
            <Ic name="translate" />{busy ? w().translating : err ? w().translateFailed : w().translate}
        </button>
    );
}
