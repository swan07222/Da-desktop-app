import { post } from '../../shared/lib/api';
import { path } from '../../shared/lib/path';
import { loadList } from './conversations';
import { cancelEdit } from './drafts';
import { reason } from './errors';
import { dropDeleted, dropHeard } from './gone';
import { replaceMsg, set, state, version } from './state';
import type { Msg } from './types';

export const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏', '👌', '🎉'];

/** The same emoji again takes mine off */
export async function reactMsg(id: string, seq: number, emoji: string) {
    const v = version(id);
    try {
        const d = await post<{ message: Msg }>(path`/chat/api/c/${id}/messages/${seq}/react`, JSON.stringify({ emoji }), { headers: { 'content-type': 'application/json' } });
        if (v !== version(id)) return;
        if (d?.message) { replaceMsg(id, d.message); dropHeard(id); }
    } catch (err) {
        if (v !== version(id)) return;
        set({ notice: reason(err) });
    }
}

/** To up to 10 conversations; throws the site's words */
export async function forwardMsg(id: string, seq: number, to: string[]) {
    const v = version(id);
    await post(path`/chat/api/c/${id}/messages/${seq}/forward`, JSON.stringify({ to }), { headers: { 'content-type': 'application/json' } });
    if (v !== version(id)) return;
    void loadList().catch(() => {});
}

export async function saveEdit(text: string) {
    const e = state().editing;
    if (!e) return;
    const v = version(e.conv);
    try {
        const d = await post<{ message: Msg }>(path`/chat/api/c/${e.conv}/messages/${e.seq}/edit`, { text });
        if (v !== version(e.conv)) return;
        replaceMsg(e.conv, d.message);
        if (state().editing === e) cancelEdit();
        void loadList().catch(() => {});
    } catch (err) {
        if (v !== version(e.conv)) return;
        set({ notice: reason(err) });
    }
}

/** For everyone, at any time, leaving nothing to see. The live event may come before the answer, or not at all */
export async function deleteMsg(id: string, seq: number) {
    const v = version(id);
    try {
        await post(path`/chat/api/c/${id}/messages/${seq}/delete`);
        if (v !== version(id)) return;
        dropDeleted(id, [seq]);
        void loadList().catch(() => {});
    } catch (err) {
        if (v !== version(id)) return;
        set({ notice: reason(err) });
    }
}

export async function recallMsg(id: string, seq: number) {
    const v = version(id);
    try {
        const d = await post<{ message: Msg }>(path`/chat/api/c/${id}/messages/${seq}/recall`);
        if (v !== version(id)) return;
        replaceMsg(id, d.message);
        const editing = state().editing;
        if (editing?.conv === id && editing.seq === seq) cancelEdit();
        void loadList().catch(() => {});
    } catch (err) {
        if (v !== version(id)) return;
        set({ notice: reason(err) });
    }
}
