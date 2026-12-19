// Ybtianke Studio as the window sees it (src/main/studio/studio.js through the bridge): the shots in Documents\Ybtianke Studio, whether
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

/** The task last sent to Studio from the app (the main process itself names the task when Blender closes: 'open' { screen: 'tasks' }) */
export const lookAt = (_taskId: string) => {};

let users = 0;
let timers: ReturnType<typeof setInterval>[] = [];
let setup = 0; // asked for at most 5 minutes: a PC without Studio in the app does not keep asking
/** A screen that shows Studio's state: the timers run while at least one does */
function use() {
    start();
    if (users++ === 0) {
        // while Blender runs, or while Studio is still being set up on this PC, its state is asked again (every 10 s, 3 s while
        // setting up); the main process tells about most other changes itself
        timers = [
            setInterval(() => { const s = studio.get().state; if (s?.running && !document.hidden) void loadStudio(); }, 10_000),
            setInterval(() => { const s = studio.get().state; if (s && !s.installed && !document.hidden && setup++ < 100) void loadStudio(); }, 3_000)
        ];
    }
    return () => {
        if (--users === 0) { timers.forEach(clearInterval); timers = []; }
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
