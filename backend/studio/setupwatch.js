// @ts-check
'use strict';

// Studio's folder is set up from the installed Ybtianke Studio at start, and again whenever that program (or Blender) is
// installed, updated or removed while the app runs, so nobody has to start this app again for it.

/** A set-up that failed is tried again after this long: a file another program held is free by then */
const AGAIN_MS = 60_000;
/** Why it failed, for the Studio page: its own words, else what Windows said and what to do about it */
const wordsOf = (err) => {
    if (err && err.zh && err.en) return { zh: err.zh, en: err.en };
    const why = String((err && (err.code || err.message)) || err).slice(0, 120);
    return {
        zh: `Studio 的文件夹没有准备好（${why}）。应用会自动再试；如果一直这样，请重启电脑。`,
        en: `The Studio folder could not be set up (${why}). The app tries again by itself; if it stays like this, restart the PC.`
    };
};

/**
 * studio: createStudio's; windowOpen(): is Studio's own window open; onChange(): what the screens show of Studio may have changed.
 * → { look() (asked every few seconds: it only reads a few small files), error() }: { zh, en } of a set-up that failed, else null
 */
function createSetupWatch({ studio, windowOpen = async () => false, onChange = () => {}, clock = Date.now }) {
    let seen = '';
    let looking = false;
    let error = /** @type {{ zh: string, en: string } | null} */ (null);
    // a set-up that failed is tried again: at once when Blender, which was open, closes, else now and then
    const now = () => `${studio.mark()} ${error ? `${studio.running()} ${Math.floor(clock() / AGAIN_MS)}` : ''}`;
    async function look() {
        if (looking || now() === seen) return;
        looking = true;
        try {
            // Studio's own window sets the folder up itself: never both at once. Looked at again when it did, or has closed
            if (studio.setupDue() && await windowOpen()) return;
            try {
                await studio.setup();
                error = null;
            } catch (err) {
                error = wordsOf(err);
            }
            seen = now();
            onChange();
        } finally { looking = false; }
    }
    return { look, error: () => error };
}

module.exports = { createSetupWatch };
