// Handing in a task's files, or only checking them. Kept outside the page: a large file is checked for minutes, and the person may
// open another screen meanwhile; its answer is said wherever they are, and shown when they come back to the task.
import { reload } from '../../app/router';
import { ApiError, getJson, post } from '../../shared/lib/api';
import { call, on } from '../../shared/lib/bridge';
import { errorText } from '../../shared/lib/errorText';
import { createStore, useStore } from '../../shared/lib/store';
import type { PageObject } from '../../shared/lib/types';
import { t } from '../../shared/i18n/i18n';
import { toast } from '../../shared/ui/overlay';
import { itemUrl } from './parts';
import { clearFiles } from './uploads';

export type Step = 'check' | 'submit';
type Found = { ok: boolean; errors: string[]; warnings: string[] };
/** step: under way; long: the site checks it in the background; found: what the last one said */
export type HandIn = { step: Step | ''; long: boolean; found: Found | null };
const IDLE: HandIn = { step: '', long: false, found: null };
const store = createStore<Record<string, HandIn>>({});
let turn = 0;
on('signed-out', () => { turn += 1; store.set({}); });
export const useHandIn = (id: string) => useStore(store, (all) => all[id]) ?? IDLE;
const patch = (id: string, p: Partial<HandIn>) => store.set({ ...store.get(), [id]: { ...(store.get()[id] ?? IDLE), ...p } });

type Answer = { job?: string; url: string; ok: boolean; status?: string; errors: string[]; warnings: string[] };
const ASK_MS = 3000;
const TRIES = 20;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** No answer at all: the site may have done it all the same */
const lost = (e: unknown) => !(e instanceof ApiError) || e.status >= 500 || e.status === 0;

/** The answer of a check in the background; a connection lost for a while does not lose it */
async function askJob(id: string): Promise<Answer> {
    for (let n = 1; ; n++) {
        try { return await getJson<Answer>(`/work/jobs/${encodeURIComponent(id)}`); } catch (err) {
            if (!lost(err) || n >= TRIES) throw err;
            await wait(ASK_MS);
        }
    }
}
/** Whether a newer version than the one shown is there: the answer to a hand-in was lost, not the hand-in */
async function arrived(id: string, version: number) {
    const r = await call<{ page?: PageObject }>('site.visit', itemUrl(id), { method: 'GET' }).catch(() => null);
    const v = r?.page?.props.versions as { version: number }[] | undefined;
    return Boolean(v?.length && v[0].version > version);
}

export type Task = { id: string; code: string; /** the newest version handed in so far (0: none) */ version: number };
/** fields: the note, the text and the link; uploads: the files' ids. done: the site has it (what was typed can go) */
export async function handIn(task: Task, step: Step, fields: URLSearchParams, uploads: string[], done: () => void) {
    const { id } = task;
    if (store.get()[id]?.step) return;
    const mine = turn;
    const here = () => location.pathname === itemUrl(id);
    const body = new URLSearchParams(fields);
    for (const x of uploads) body.append('uploads', x);
    patch(id, { step, long: false, found: null });
    let found: Found | null = null;
    let text = '';
    try {
        let r = await post<Answer>(`${itemUrl(id)}/${step}`, body);
        while (r.job && mine === turn) {
            patch(id, { long: true });
            await wait(ASK_MS);
            r = await askJob(r.job);
        }
        if (step === 'check') found = { ok: r.ok, errors: r.errors ?? [], warnings: r.warnings ?? [] };
        else text = t(r.status === 'approved' ? 'work.said.doneNow' : 'work.said.handedIn');
    } catch (err) {
        if (step === 'submit' && lost(err) && mine === turn && await arrived(id, task.version)) text = t('work.said.handedIn');
        else {
            const errors = err instanceof ApiError ? (err.data as { errors?: string[] } | null)?.errors : null;
            found = { ok: false, errors: errors?.length ? errors : [errorText(err)], warnings: [] };
        }
    }
    // signed out meanwhile: no longer anybody's
    if (mine !== turn) return;
    patch(id, { step: '', long: false, found });
    if (text) {
        clearFiles(id);
        done();
        toast(here() ? text : `${task.code}: ${text}`);
        if (here()) void reload({ quiet: false });
    } else if (!here() && found) {
        // the task's page shows what was found
        toast(`${task.code}: ${[t(found.ok ? 'page.work-item.checksFine' : 'page.work-item.checksFound'), ...found.errors.slice(0, 1)].join(' ')}`);
    }
}
