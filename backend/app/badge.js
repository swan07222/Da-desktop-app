// @ts-check
'use strict';

// The unread count on the taskbar: a small red circle with the number, drawn as pixels (nativeImage cannot read SVG)

const { nativeImage } = require('electron');

// 3×5 digits (and +) for the badge: each row is 3 bits, the left one first
const GLYPHS = {
    0: [7, 5, 5, 5, 7], 1: [2, 6, 2, 2, 7], 2: [7, 1, 7, 4, 7], 3: [7, 1, 7, 1, 7], 4: [5, 5, 7, 1, 1],
    5: [7, 4, 7, 1, 7], 6: [7, 4, 7, 5, 7], 7: [7, 1, 1, 1, 1], 8: [7, 5, 7, 5, 7], 9: [7, 5, 7, 1, 7], '+': [0, 2, 7, 2, 0]
};
const BADGE = 32;
/** The badge as BGRA pixels (BADGE × BADGE): a red circle, the text in white, centred */
function badgePixels(text) {
    const px = Buffer.alloc(BADGE * BADGE * 4);
    const put = (x, y, [b, g, r]) => { const i = (y * BADGE + x) * 4; px[i] = b; px[i + 1] = g; px[i + 2] = r; px[i + 3] = 255; };
    const c = (BADGE - 1) / 2;
    for (let y = 0; y < BADGE; y++) for (let x = 0; x < BADGE; x++) if ((x - c) ** 2 + (y - c) ** 2 <= (c + 0.5) ** 2) put(x, y, [0x4d, 0x48, 0xe5]);
    const chars = [...String(text)].filter((ch) => GLYPHS[ch]);
    const scale = chars.length > 2 ? 2 : 3;
    const gap = scale > 2 ? 2 : 1;
    const width = chars.length * 3 * scale + Math.max(0, chars.length - 1) * gap;
    let left = Math.round((BADGE - width) / 2);
    const top = Math.round((BADGE - 5 * scale) / 2);
    for (const ch of chars) {
        GLYPHS[ch].forEach((row, gy) => {
            for (let gx = 0; gx < 3; gx++) {
                if (!(row & (4 >> gx))) continue;
                for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) put(left + gx * scale + dx, top + gy * scale + dy, [255, 255, 255]);
            }
        });
        left += 3 * scale + gap;
    }
    return px;
}

/** The badge as an image for the taskbar */
const badgeImage = (text) => nativeImage.createFromBitmap(badgePixels(text), { width: BADGE, height: BADGE });

module.exports = { badgeImage };
