// @ts-check
'use strict';

// Where the window opens: the size and place it had, unless that place is not on a screen any more (a monitor was unplugged):
// a window there could not be seen or dragged back. No Electron here, so it can be tested.

const SIZE = { width: 1280, height: 820 };
/** Enough of the title bar to take hold of */
const GRIP = { width: 120, height: 30 };

/** @typedef {{ x: number, y: number, width: number, height: number }} Area */

/**
 * kept: the bounds in the settings (anything may be in there); areas: each screen without its taskbar. No x and y: centred
 * @param {any} kept
 * @param {Area[]} areas
 */
function placeOn(kept, areas) {
    const b = kept && typeof kept === 'object' ? kept : {};
    const whole = (/** @type {unknown} */ n) => Number.isSafeInteger(n);
    const size = whole(b.width) && whole(b.height) && b.width > 0 && b.height > 0 ? { width: b.width, height: b.height } : { ...SIZE };
    if (!whole(b.x) || !whole(b.y)) return size;
    const seen = areas.some((a) => Math.min(b.x + size.width, a.x + a.width) - Math.max(b.x, a.x) >= GRIP.width
        && b.y >= a.y - 8 && b.y + GRIP.height <= a.y + a.height);
    return seen ? { x: b.x, y: b.y, ...size } : size;
}

module.exports = { placeOn };
