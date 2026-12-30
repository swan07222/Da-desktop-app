import { ApiError, post } from '../../shared/lib/api';
import { path } from '../../shared/lib/path';
import { dropDeleted } from './gone';
import { me } from './state';

// "Delete for me": messages off my own view only, everybody else still sees them. The site keeps them, so the chat list, the site
// and the phone leave them out too. Until it has them they wait on this PC, per account and conversation (another person signing
// in here sees everything); before the site kept them they stayed here for good, and go to it the same way

const PREFIX = 'm3d.hidden.';
const keyOf = (account: string, conv: string) => `${PREFIX}${account}.${conv}`;

function read(key: string): number[] {
    try {
        const v = JSON.parse(localStorage.getItem(key) || '[]');
        return Array.isArray(v) ? v.filter((x) => Number.isSafeInteger(x) && x > 0) : [];
    } catch { return []; }
}
function keep(key: string, seqs: number[]) {
    try { if (seqs.length) localStorage.setItem(key, JSON.stringify(seqs.slice(-2000))); else localStorage.removeItem(key); } catch { /* not kept */ }
}

/** What waits here for this account: [conversation, its messages]. The oldest lists name no account: whoever is signed in had them hidden */
function waiting(account: string): [string, number[]][] {
    const found: [string, number[]][] = [];
    for (const key of Object.keys(localStorage).filter((k) => k.startsWith(PREFIX))) {
        const [first, conv] = key.slice(PREFIX.length).split('.');
        if (conv !== undefined && first !== account) continue;
        const id = conv ?? first;
        const seqs = read(key);
        if (conv === undefined) { keep(keyOf(account, id), [...read(keyOf(account, id)), ...seqs]); keep(key, []); }
        if (seqs.length && !found.some(([x]) => x === id)) found.push([id, read(keyOf(account, id))]);
    }
    return found;
}

/** Out of every list and chat here, also with only the copy on this PC to show */
export function dropHidden() {
    for (const [id, seqs] of me ? waiting(me) : []) dropDeleted(id, seqs);
}

let sending = false;
// Refused (no longer in that chat, or a site from before it could keep them): not asked again until the app starts anew
const refused = new Set<string>();
/** On to the site; what does not get there waits for the next list that comes from it */
export async function sendHidden() {
    const account = me;
    if (!account || sending) return;
    sending = true;
    try {
        for (const [id, seqs] of waiting(account)) {
            if (refused.has(keyOf(account, id))) continue;
            try {
                await post(path`/chat/api/c/${id}/messages/remove`, JSON.stringify({ seqs }), { headers: { 'content-type': 'application/json' } });
                // (more may have been hidden meanwhile)
                keep(keyOf(account, id), read(keyOf(account, id)).filter((x) => !seqs.includes(x)));
            } catch (err) {
                if (err instanceof ApiError && (err.status === 403 || err.status === 404)) refused.add(keyOf(account, id));
            }
            if (me !== account) return;
        }
    } finally { sending = false; }
}

export function hideMsg(id: string, seq: number) {
    keep(keyOf(me, id), [...read(keyOf(me, id)), seq]);
    dropDeleted(id, [seq]);
    void sendHidden();
}
