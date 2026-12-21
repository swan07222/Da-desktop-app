import type { Msg, Pending } from './store';

/**
 * The messages still shown as "sending" in a conversation: a pending one whose message the live push has already brought is
 * shown once, as that message. Matched one to one: by the cid it was sent with when the site sends it back (clientId), else a
 * text-only message of mine with the same text that came after it was sent. Each message stands for one pending message only,
 * so the same words sent twice show twice.
 */
export function unconfirmed(pending: Pending[], list: Msg[], me: string, conv: string): Pending[] {
    const mine = pending.filter((p) => p.conv === conv);
    if (!mine.length) return mine;
    const taken = new Set<number>();
    const gone = new Set<Pending>();
    // first the sure matches (the site echoed the cid)
    for (const p of mine) {
        const m = list.find((x) => x.clientId && x.clientId === p.cid && !taken.has(x.seq));
        if (m) { taken.add(m.seq); gone.add(p); }
    }
    // then by text, oldest pending first, each message once
    for (const p of mine) {
        if (gone.has(p) || p.failed || p.file || !p.text) continue;
        const m = list.find((x) => !taken.has(x.seq) && !x.clientId && x.from === me && x.text === p.text && !x.file && x.seq > (p.after ?? Infinity));
        if (m) { taken.add(m.seq); gone.add(p); }
    }
    return mine.filter((p) => !gone.has(p));
}
