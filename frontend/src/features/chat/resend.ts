// Messages the connection lost go again by themselves: when the live connection is back (or the app starts with one), and after a
// growing pause while the site does not answer. Each keeps its cid, so one that did arrive is not saved twice. What the site refused,
// and what was written longer ago than MAX_AGE_MS, waits for a press on Retry. (The phone app's services/chat/resend.ts)
import { on } from '../../shared/lib/bridge';
import { sendAgain } from './sending';
import { generation, onReset, state, watchPending } from './state';
import type { Pending } from './types';

const MAX_AGE_MS = 24 * 3600_000;
const PAUSES = [15_000, 30_000, 60_000, 300_000];

let running = false;
let tries = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

/** It got no answer (unsure), so it may go again without asking */
const isLost = (p: Pending) => p.failed && Boolean(p.unsure) && !p.noFile && Date.now() - Date.parse(p.at) < MAX_AGE_MS;

function later() {
    // several that fail together wait for one pause, not for a longer one each
    if (running || timer) return;
    timer = setTimeout(() => void resend(), PAUSES[Math.min(tries++, PAUSES.length - 1)]);
}

/** The lost messages now, oldest first, one after another; the first that gets no answer again ends the round */
export async function resend() {
    clearTimeout(timer);
    timer = undefined;
    if (running) return;
    running = true;
    const started = generation;
    try {
        for (const p of state().pending.filter(isLost)) {
            // sent by hand, changed or thrown away meanwhile
            const now = state().pending.find((x) => x.key === p.key);
            if (!now || !isLost(now)) continue;
            await sendAgain(now);
            if (started !== generation) return;
            if (state().pending.some((x) => x.key === p.key && isLost(x))) break;
            tries = 0;
        }
    } finally { running = false; }
    if (state().pending.some(isLost)) later();
}

let hooked = false;
/** For as long as the window runs, whichever screen is open */
export function hookResend() {
    if (hooked) return;
    hooked = true;
    on('live-state', (up) => { if (up) { tries = 0; void resend(); } });
    watchPending((list) => { if (list.some(isLost)) later(); });
}

onReset(() => { clearTimeout(timer); timer = undefined; tries = 0; });
