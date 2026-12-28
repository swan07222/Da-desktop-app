// What a person typed in a page and has not sent yet, kept on this PC so that another screen, a restart or an update of the app
// does not lose it (the website's core/drafts.ts). One draft per person and object: key names the object and the field, e.g.
// `work-talk:${item.id}`; add what makes an old draft wrong (a version) to it. Dropped once the site took it, after a month, and all
// of them at sign-out. (The chat keeps its own, features/chat/drafts.ts.)
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { on } from './bridge';
import { useShared } from './hooks';

const PREFIX = 'm3d.typed.';
const MONTH = 30 * 24 * 3600_000;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
type Row = { at: number; value: unknown };

const read = (place: string): Row | null => { try { return JSON.parse(localStorage.getItem(place) || 'null') as Row | null; } catch { return null; } };
const places = () => { try { return Object.keys(localStorage).filter((k) => k.startsWith(PREFIX)); } catch { return []; } };
const remove = (place: string) => { try { localStorage.removeItem(place); } catch { /* storage blocked */ } };
let pruned = false;
function load<T>(place: string): T | undefined {
    if (!pruned) {
        pruned = true;
        for (const k of places()) if (!(Date.now() - Number(read(k)?.at) < MONTH)) remove(k);
    }
    return place ? (read(place)?.value as T | undefined) : undefined;
}
function store(place: string, value: unknown) {
    if (!place) return;
    if (value === undefined) { remove(place); return; }
    try { localStorage.setItem(place, JSON.stringify({ at: Date.now(), value } satisfies Row)); } catch { /* storage blocked or full: only this page has it */ }
}
/** Signed out: nothing typed stays for the next person */
export const dropTyped = () => places().forEach(remove);
on('signed-out', dropTyped);

const usePlace = (key: string) => {
    const me = useShared()?.me?.id || '';
    return key && `${PREFIX}${me}.${key}`;
};

/** Like useState, but the value outlives the page; clear() forgets the draft and goes back to initial */
export function useDraft<T>(key: string, initial: T): [value: T, set: (v: T | ((p: T) => T)) => void, clear: () => void] {
    const at = usePlace(key);
    const start = () => ({ at, value: load<T>(at) ?? initial });
    const [state, setState] = useState(start);
    // the same component now shows another object: that one's draft
    const cur = useRef(state);
    if (cur.current.at !== at) cur.current = start();
    const first = useRef(initial);
    first.current = initial;
    const put = useCallback((value: T) => { cur.current = { at, value }; setState(cur.current); }, [at]);
    const set = useCallback((v: T | ((p: T) => T)) => {
        const next = typeof v === 'function' ? (v as (p: T) => T)(cur.current.value) : v;
        store(at, same(next, first.current) ? undefined : next);
        put(next);
    }, [at, put]);
    const clear = useCallback(() => { store(at, undefined); put(first.current); }, [at, put]);
    return [cur.current.value, set, clear];
}

/** The text fields of a form, by name (a name is used once in the forms this is for) */
const texts = (form: HTMLFormElement) => ([...form.elements] as (HTMLInputElement | HTMLTextAreaElement)[])
    .filter((f) => f.name && f.matches('textarea, input[type="text"], input[type="url"], input[type="number"]'));

/**
 * Keeps what is typed in the text fields of a form (they use defaultValue) and puts it back when the form is opened again. key ''
 * turns it off. Returns clear(), to call once the site took the form
 */
export function useFormDraft(form: RefObject<HTMLFormElement | null>, key: string) {
    const at = usePlace(key);
    useEffect(() => {
        const el = form.current;
        if (!el || !at) return undefined;
        const draft = load<Record<string, string>>(at);
        // only an untouched field: what is on the screen is newer
        for (const f of texts(el)) if (draft && typeof draft[f.name] === 'string' && f.value === f.defaultValue) f.value = draft[f.name];
        const save = () => {
            const now = texts(el).filter((f) => f.value !== f.defaultValue).map((f) => [f.name, f.value]);
            store(at, now.length ? Object.fromEntries(now) : undefined);
        };
        el.addEventListener('input', save);
        return () => el.removeEventListener('input', save);
    }, [form, at]);
    return useCallback(() => store(at, undefined), [at]);
}
