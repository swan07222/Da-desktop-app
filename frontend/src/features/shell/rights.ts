// What the site lets this person use, asked once per sign-in: Meetings (it has a meeting server) and Briefs (team leaders)
import { useEffect, useState } from 'react';
import { call, on } from '../../shared/lib/bridge';
import { usePoll } from '../../shared/lib/live';
import { createStore, useStore } from '../../shared/lib/store';

/** Bumped when the account changed while the app is open: what was asked once per sign-in is asked again */
const asks = createStore(0);
const rights: { asked: Promise<boolean> | null; known: boolean }[] = [];

/** The account got another role or work group while the app is open (features/session/AccountWatch) */
export function askRightsAgain() {
    for (const right of rights) right.asked = null;
    asks.set(asks.get() + 1);
}

function createRight(channel: 'meet.available' | 'auth.canBriefs') {
    // known: the last answer. A rail drawn again starts from it, so the item does not drop out for a moment
    const right: (typeof rights)[number] = { asked: null, known: false };
    rights.push(right);
    on('signed-out', () => { right.asked = null; right.known = false; });
    return function useRight(up: boolean) {
        const [yes, setYes] = useState(right.known);
        const again = useStore(asks);
        const [tries, setTries] = useState(0);
        usePoll(() => { if (!right.asked) setTries((n) => n + 1); }, up ? 60_000 : null);
        // biome-ignore lint/correctness/useExhaustiveDependencies: another right of this person (again) or no answer the last time (tries) asks once more (triggers)
        useEffect(() => {
            if (!up) return;
            let gone = false;
            // (no answer says nothing about the right: what was known stays, and it is asked again)
            const asked = right.asked ??= call<boolean>(channel).then(Boolean, () => { if (right.asked === asked) right.asked = null; return right.known; });
            void asked.then((x) => { if (right.asked === asked) right.known = x; if (!gone) setYes(x); });
            return () => { gone = true; };
        }, [up, again, tries]);
        return yes;
    };
}

export const useMeetings = createRight('meet.available');
/** The site's own page decides who gets briefs */
export const useBriefs = createRight('auth.canBriefs');
