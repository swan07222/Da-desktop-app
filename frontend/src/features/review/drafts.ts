// What a reviewer has written about an upload and not sent yet: the note, the problem types, the marked frames. Kept per person,
// desk, shot, version and decision, so going back to the list, closing the window or an update of the app loses nothing; dropped
// once decided, a week later, or at sign-out. In memory first; also in this window's own database (the marked frames are
// pictures, too big for localStorage).
import type { Draft, DraftMark, Upload } from './types';

const WEEK = 7 * 24 * 3600_000;
type Words = Omit<Draft, 'marks'>;
type Row = { key: string; at: number; words?: Words; marks?: DraftMark[] };

const kept = new Map<string, Draft>();
/** a draft of a version or decision that was replaced while its screen was open: for the one that is opened next */
const carried = new Map<string, { key: string; submission: string; draft: Draft }>();

const shotKey = (me: string, p: Pick<Upload, 'desk' | 'taskId'>) => [me, p.desk, p.taskId].join('|');
export const draftKey = (me: string, p: Pick<Upload, 'desk' | 'taskId' | 'submission' | 'stamp'>) => [shotKey(me, p), p.submission, p.stamp].join('|');

// ---------- the window's database; without one (private mode, tests) only memory ----------
let opening: Promise<IDBDatabase | null> | null = null;
function database() {
    opening ??= new Promise((done) => {
        try {
            const ask = indexedDB.open('m3d-review', 1);
            ask.onupgradeneeded = () => { ask.result.createObjectStore('drafts', { keyPath: 'key' }); };
            ask.onsuccess = () => done(ask.result);
            ask.onerror = ask.onblocked = () => done(null);
        } catch { done(null); }
    });
    return opening;
}
async function run<T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
    const db = await database();
    if (!db) return undefined;
    return new Promise((done) => {
        try {
            const deal = db.transaction('drafts', mode);
            const ask = work(deal.objectStore('drafts'));
            ask.onsuccess = () => done(ask.result);
            ask.onerror = () => done(undefined);
            // at once: a window that closes or reloads now must not take the last words with it
            if (mode === 'readwrite') deal.commit();
        } catch { done(undefined); }
    });
}
const put = (row: Row) => run('readwrite', (s) => s.put(row));
const remove = (key: string) => run('readwrite', (s) => s.delete(key));

let pruned = false;
async function prune() {
    if (pruned) return;
    pruned = true;
    const rows = await run<Row[]>('readonly', (s) => s.getAll());
    for (const r of rows ?? []) if (!(Date.now() - r.at < WEEK)) void remove(r.key);
}

const wordsKey = (key: string) => `${key}#words`;
const marksKey = (key: string) => `${key}#marks`;

/** What was written about this version before; null: nothing */
export async function openDraft(me: string, p: Upload): Promise<Draft | null> {
    const key = draftKey(me, p);
    void prune();
    const from = carried.get(shotKey(me, p));
    if (from) {
        carried.delete(shotKey(me, p));
        if (from.key !== key) dropDraft(from.key);
        // the same version decided meanwhile: all of it still fits. A newer version: the note only, the frames are another video's
        const draft = from.submission === p.submission ? from.draft : { ...from.draft, reasons: p.reasons?.picked ?? [], notAttempt: p.notAttempt, marks: [] };
        saveDraft(key, draft);
        return draft;
    }
    const here = kept.get(key);
    if (here) return here;
    const rows = Promise.all([run<Row>('readonly', (s) => s.get(wordsKey(key))), run<Row>('readonly', (s) => s.get(marksKey(key)))]);
    // a database that does not answer must not keep the shot from opening
    const [w, m] = await Promise.race([rows, new Promise<undefined[]>((done) => { setTimeout(() => done([]), 2000); })]);
    if (!w?.words && !m?.marks?.length) return null;
    const draft: Draft = { note: '', reasons: p.reasons?.picked ?? [], notAttempt: p.notAttempt, ...w?.words, marks: m?.marks ?? [] };
    kept.set(key, draft);
    return draft;
}

export function saveDraft(key: string, d: Draft) {
    const { marks, ...words } = d;
    void put({ key: wordsKey(key), at: Date.now(), words });
    // the pictures are big: only when they change, not with every letter
    if (kept.get(key)?.marks !== marks) void put({ key: marksKey(key), at: Date.now(), marks });
    kept.set(key, d);
}

/** Decided, or nothing is left in it */
export function dropDraft(key: string) {
    kept.delete(key);
    void remove(wordsKey(key));
    void remove(marksKey(key));
}

/** The version or decision on screen was replaced: what was written about it goes to the one that is opened next */
export function carryDraft(me: string, p: Upload, draft: Draft) {
    carried.set(shotKey(me, p), { key: draftKey(me, p), submission: p.submission, draft });
}

/** Signed out: nothing of this person stays for the next one */
export function forgetDrafts() {
    kept.clear();
    carried.clear();
    void run('readwrite', (s) => s.clear());
}
