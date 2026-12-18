/** Whether a chat message is worth translating for the reader, and a small memory of translations (pure: tested in test/window.test.js) */

const CJK = /[\u3400-\u9fff]/g;
const LATIN = /[A-Za-z]/g;

/** What carries no language: addresses, e-mail, shot codes (T001), file names and other words with digits */
export function wordsOnly(text: string): string {
    return text
        .replace(/\bhttps?:\/\/\S+|\bwww\.\S+/gi, ' ')
        .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, ' ')
        .replace(/\S+\.[A-Za-z0-9]{1,5}\b/g, ' ')
        .replace(/\b[A-Za-z_-]*\d[\w-]*\b/g, ' ');
}

/**
 * The text is in the other language than mine: Chinese for an English reader; for a Chinese reader, mostly Latin letters (more
 * than half of the letters, and at least one word of 3 letters), not a code, link or file name in a Chinese sentence
 */
export function isForeign(text: string, lang: string): boolean {
    const plain = wordsOnly(text);
    const cjk = (plain.match(CJK) || []).length;
    if (lang === 'en') return cjk > 0;
    const latin = (plain.match(LATIN) || []).length;
    return /[A-Za-z]{3,}/.test(plain) && latin > cjk && latin / (latin + cjk) > 0.5;
}

/** A map that keeps only the last `max` entries used */
export function lru<V>(max: number) {
    const m = new Map<string, V>();
    return {
        get(k: string): V | undefined {
            const v = m.get(k);
            if (v !== undefined) { m.delete(k); m.set(k, v); }
            return v;
        },
        set(k: string, v: V) {
            m.delete(k);
            m.set(k, v);
            while (m.size > max) m.delete(m.keys().next().value as string);
        },
        get size() { return m.size; }
    };
}
