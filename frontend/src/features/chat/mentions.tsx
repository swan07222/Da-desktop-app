// "@" and a few letters in the message box offer the people of the chat; a message that names one tells them
import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { t } from '../../shared/i18n/i18n';
import { setDraft, useChat } from './store';

/** The @ list of the message box of chat id; text: the box */
export function useMentions(id: string, text: RefObject<HTMLTextAreaElement | null>) {
    const members = useChat((s) => s.convs.find((c) => c.id === id)?.members);
    const [at, setAt] = useState<{ q: string; from: number } | null>(null);
    const [pick, setPick] = useState(0);
    const list = at ? (members || []).filter((m) => m.name.toLowerCase().includes(at.q.toLowerCase())).slice(0, 6) : [];
    const blurTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
    useEffect(() => () => clearTimeout(blurTimer.current), []);
    /** Something was typed: is a name begun before the cursor? */
    const look = (el: HTMLTextAreaElement) => {
        const before = el.value.slice(0, el.selectionStart ?? el.value.length);
        const m = /(^|\s)@([^\s@]{0,20})$/.exec(before);
        setAt(m ? { q: m[2], from: before.length - m[2].length - 1 } : null);
        setPick(0);
    };
    const put = (name: string) => {
        if (!at) return;
        const el = text.current!;
        const end = el.selectionStart ?? el.value.length;
        const next = `${el.value.slice(0, at.from)}@${name} ${el.value.slice(end)}`;
        // drawn at once: the next letter goes behind the name, however soon it is typed
        flushSync(() => { setDraft(id, { text: next }); setAt(null); });
        const p = at.from + name.length + 2;
        el.focus();
        el.setSelectionRange(p, p);
    };
    /** A key pressed in the box, when it is the list's: ↑ ↓ move the choice, Enter or Tab takes it, Escape closes → was it? */
    const key = (e: KeyboardEvent<HTMLTextAreaElement>) => {
        if (!list.length) return false;
        if (e.key === 'ArrowDown') setPick((n) => Math.min(list.length - 1, n + 1));
        else if (e.key === 'ArrowUp') setPick((n) => Math.max(0, n - 1));
        else if ((e.key === 'Enter' || e.key === 'Tab') && !e.nativeEvent.isComposing) put(list[pick]?.name || list[0].name);
        else if (e.key === 'Escape') setAt(null);
        else return false;
        e.preventDefault();
        return true;
    };
    /** The box lost the keyboard: the list closes a moment later (a click on a name comes first) */
    const blur = () => { clearTimeout(blurTimer.current); blurTimer.current = setTimeout(() => setAt(null), 150); };
    /** Who a message names (at most 20). The whole name only: "@Li" is not a mention of "Lin" (it ends at a space, punctuation or the end) */
    const namedIn = (value: string) => {
        const named = (name: string) => new RegExp(`@${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[\\s,.!?;:，。！？；：、)）])`, 'u').test(value);
        return (members || []).filter((m) => m.name && named(m.name)).map((m) => m.id).slice(0, 20);
    };
    return { list, pick, look, put, key, blur, namedIn };
}

/** The list above the box, which keeps the focus (aria-activedescendant); a click takes a name too */
export function MentionList({ id, at }: { id: string; at: ReturnType<typeof useMentions> }) {
    if (!at.list.length) return null;
    return (
        <ul className="dk-at-list" id={`chatAt-${id}`} role="listbox" aria-label={t('chat.Composer.mention')}>
            {at.list.map((m, i) => (
                // biome-ignore lint/a11y/useKeyWithClickEvents: chosen from the message box's keys (a combobox)
                <li key={m.id} id={`chatAt-${id}-${i}`} role="option" aria-selected={i === at.pick} onMouseDown={(e) => { e.preventDefault(); at.put(m.name); }}>@{m.name}</li>
            ))}
        </ul>
    );
}
