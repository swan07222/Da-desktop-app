import { post } from '../../shared/lib/api';
import { call, on, pathOf } from '../../shared/lib/bridge';
import { path } from '../../shared/lib/path';
import type { Msg, Pending } from './store';

export type SendAnswer = { status?: number; message?: Msg; error?: string; code?: string; zh?: string; en?: string; hint?: { zh?: string; en?: string } };
type Result = { status: number; data: SendAnswer | null };

/** Keep the server's idempotency key on every path, including retries and file uploads. */
export async function submitMessage(
    pending: Pending,
    cancelled: () => boolean,
    progress: (percent: number) => void
): Promise<Result> {
    const { conv: id, text, cid, file, reply, voice, mentions = [] } = pending;
    const shots = pending.shots.map(shot => shot.id);
    if (file && (reply || voice)) {
        const form = new FormData();
        form.append('cid', cid);
        if (text.trim()) form.append('text', text);
        if (reply) form.append('replyTo', String(reply.seq));
        if (voice) form.append('voice', String(Math.round(voice)));
        for (const shot of shots) form.append('shots', shot);
        for (const member of mentions) form.append('mentions', member);
        form.append('file', file, file.name || 'file');
        return { status: 201, data: await post<SendAnswer>(path`/chat/api/c/${id}/messages`, form) };
    }
    if (file) {
        const meta = { name: file.name || 'image.png', type: file.type || 'application/octet-stream', text, shots, mentions };
        const at = pathOf(file);
        const off = on('upload', u => {
            if (u.id === cid && u.total > 0 && !cancelled()) progress(Math.min(99, Math.floor(u.loaded / u.total * 100)));
        });
        try {
            const source = at ? { path: at } : { bytes: new Uint8Array(await file.arrayBuffer()) };
            if (cancelled()) throw new DOMException('Cancelled', 'AbortError');
            return { status: 201, data: await call<SendAnswer>('chat.sendData', id, cid, { ...meta, ...source }) };
        } finally {
            off();
        }
    }
    if (reply || shots.length) {
        const json = {
            text, cid, ...(reply ? { replyTo: reply.seq } : {}),
            ...(shots.length ? { shots } : {}), ...(mentions.length ? { mentions } : {})
        };
        return call<Result>('site.call', 'POST', path`/chat/api/c/${id}/messages`, { json });
    }
    const data = await call<SendAnswer>('chat.send', id, text, cid, ...(mentions.length ? [mentions] : []));
    return { status: 201, data };
}
