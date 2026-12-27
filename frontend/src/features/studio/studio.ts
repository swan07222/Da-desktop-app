// Ybtianke Studio as the window sees it (backend/studio/studio.js through the bridge): the shots in Documents\Ybtianke Studio, whether
// Studio is installed and open, and what it says the tasker is doing (now.json) and what of that the site has.
import { useEffect } from 'react';
import { call, on, type NowShared, type StudioList, type StudioState } from '../../shared/lib/bridge';
import { createStore, useStore } from '../../shared/lib/store';
import { errorText } from '../../shared/lib/errorText';

type Studio = { state: StudioState | null; list: StudioList | null; now: NowShared | null; error: string };
export const studio = createStore<Studio>({ state: null, list: null, now: null, error: '' });

let started = false;
let loading: Promise<void> | null = null;

let again = false;
export function loadStudio(): Promise<void> {
    // asked again while a load runs (Studio set up, a shot added): one more load once this one ends, so nothing old stays
    if (loading) { again = true; return loading; }
    loading = (async () => {
        try {
            const [state, list, now] = await Promise.all([call<StudioState>('studio.state'), call<StudioList>('studio.list'), call<NowShared>('studio.now')]);
            studio.set({ state, list, now, error: '' });
        } catch (e) {
            studio.patch({ error: errorText(e) });
        }
    })().finally(() => {
        loading = null;
        if (again) { again = false; void loadStudio(); }
    });
    return loading;
}

let users = 0;
let timers: ReturnType<typeof setInterval>[] = [];
/** Back in this window, maybe from Studio's installer: Studio is looked at again at once */
const lookAgain = () => { if (!document.hidden) void loadStudio(); };
/** A screen that shows Studio's state: it is looked at when the screen opens, and the timers run while at least one does */
function use() {
    start();
    if (users++ === 0) {
        if (studio.get().state) void loadStudio();
        // while Blender runs, or while there is no Studio on this PC, its state is asked again (every 10 s, 3 s while setting
        // up); the main process tells about most other changes itself (it sees a Studio that was installed meanwhile)
        timers = [
            setInterval(() => { const s = studio.get().state; if (s && (s.running || !s.installed)) lookAgain(); }, 10_000),
            setInterval(() => { if (studio.get().state?.installing) lookAgain(); }, 3_000)
        ];
        window.addEventListener('focus', lookAgain);
    }
    return () => {
        if (--users > 0) return;
        timers.forEach(clearInterval);
        timers = [];
        window.removeEventListener('focus', lookAgain);
    };
}

function start() {
    if (started) return;
    started = true;
    let soon: ReturnType<typeof setTimeout> | undefined;
    on('studio', () => { clearTimeout(soon); soon = setTimeout(() => void loadStudio(), 200); });
    on('studio-now', (now: NowShared) => studio.patch({ now }));
    void loadStudio();
}

export function useStudio() {
    useEffect(use, []);
    return useStore(studio);
}

/** The shot of a task, when it is in Studio (downloaded with "Download to Studio") */
export const shotOfTask = (list: StudioList | null, taskId: string) => list?.shots.find((s) => s.site?.taskId === taskId) ?? null;
