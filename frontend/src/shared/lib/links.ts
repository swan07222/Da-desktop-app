/** Web addresses in what people write (chat, the meeting's chat). Pure: tested in test/window-fixes.test.js */

// http and https only; Chinese punctuation and brackets end an address (a sentence goes on after it without a space)
const URL_RE = /(https?:\/\/[^\s<>"'，。、；：！？（）【】《》「」『』“”‘’…]+)/g;

/** Punctuation after an address belongs to the sentence; a closing bracket only when it was not opened inside the address */
function endOf(url: string): number {
    let end = url.length;
    for (; end > 0; end -= 1) {
        const c = url[end - 1];
        if ('.,;:!?*'.includes(c)) continue;
        const open = c === ')' ? '(' : c === ']' ? '[' : c === '}' ? '{' : '';
        if (!open) break;
        const inside = url.slice(0, end);
        if (inside.split(c).length <= inside.split(open).length) break;
    }
    return end;
}

/** The text in turns: words, address, words, address, … (odd places are addresses), nothing lost */
export function splitLinks(text: string): string[] {
    const out = [''];
    text.split(URL_RE).forEach((part, i) => {
        const end = i % 2 ? endOf(part) : 0;
        // "https://" with nothing after it is no address
        if (i % 2 && /^https?:\/\/[^/]/.test(part.slice(0, end))) out.push(part.slice(0, end), part.slice(end));
        else out[out.length - 1] += part;
    });
    return out;
}
