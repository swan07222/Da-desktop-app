/**
 * A site path with each value encoded: path`/chat/api/c/${id}/messages/${seq}` → '/chat/api/c/c_1%2F2/messages/7'. An id with a
 * slash, '?' or '#' in it stays one part of the address instead of leading somewhere else. Only for single parts (ids, codes,
 * numbers); a value that is itself a path (a base address) goes outside the template. ':' and '@' stay as they are (plain in
 * a path and a query, and the app's ids may hold them: src/main/shared/rules.js S).
 */
export function path(parts: TemplateStringsArray, ...values: (string | number)[]): string {
    let out = parts[0];
    for (let i = 0; i < values.length; i += 1) out += part(values[i]) + parts[i + 1];
    return out;
}
/** One value for an address, encoded (path`` does this for each value) */
export const part = (v: string | number) => encodeURIComponent(String(v)).replace(/%3A/gi, ':').replace(/%40/gi, '@');

/**
 * A picture address from the server as a CSS url() value, or '' when it is not one to show: only the site's own paths and
 * http(s), app: or data:image addresses, with the characters that could end the url() escaped
 */
export function cssUrl(src: string | null | undefined): string {
    const s = String(src || '').trim();
    if (!s || !(/^\/(?!\/)/.test(s) || /^(https?|app):\/\//i.test(s) || /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(s))) return '';
    return `url("${s.replace(/[\\"'()]/g, (c) => `\\${c}`).replace(/[\n\r\f]/g, '')}")`;
}
