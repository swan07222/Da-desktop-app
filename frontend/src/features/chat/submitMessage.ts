import { call, on, pathOf } from '../../shared/lib/bridge';
import { path } from '../../shared/lib/path';
import type { Msg, Pending } from './types';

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
    const progressed = () => on('upload', u => {
        if (u.id === cid && u.total > 0 && !cancelled()) progress(Math.min(99, Math.floor(u.loaded / u.total * 100)));
    });
    // the picture is with the main process, which keeps it until it is sent
    if (pending.studio) {
        const off = progressed();
        try { return { status: 201, data: await call<SendAnswer>('chat.studioShot', id, cid, { token: pending.studio.token }) }; } finally { off(); }
    }
    if (file) {
        const meta = {
            name: file.name || 'image.png', type: file.type || 'application/octet-stream', text, shots, mentions,
            ...(reply ? { replyTo: reply.seq } : {}), ...(voice ? { voice: Math.round(voice) } : {})
        };
        // MediaRecorder files live in memory. Only picked or dropped files can have a granted path.
        const picked = 'path' in file;
        const at = picked ? file.path : voice ? '' : pathOf(file);
        const off = progressed();
        try {
            const source = at ? { path: at } : { bytes: new Uint8Array(await (file as File).arrayBuffer()) };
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
