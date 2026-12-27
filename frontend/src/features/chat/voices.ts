import { set, state } from './state';

/** Voice recordings that were stopped and not sent: they wait in their conversation until the person sends or drops them */
export const holdVoice = (id: string, file: File, ms: number) => set({ voices: { ...state().voices, [id]: { file, ms } } });

export function dropVoice(id: string) {
    const { [id]: _, ...voices } = state().voices;
    set({ voices });
}

/** After a send the microphone stands where Send was: a press this soon after it was meant for Send */
const AFTER_SEND_MS = 700;

/** Tells a press on the microphone from one that was meant for Send (clicks: which click of a double click it is) */
export function micPress() {
    let until = 0;
    return {
        sent: () => { until = Date.now() + AFTER_SEND_MS; },
        isMeant(clicks: number) {
            const soon = Date.now() < until;
            if (soon) until = Date.now() + AFTER_SEND_MS; // a key held down goes on pressing
            return !soon && clicks < 2;
        }
    };
}
