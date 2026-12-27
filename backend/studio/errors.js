// @ts-check
'use strict';

// What can go wrong with Studio, in words the window shows as they are (Chinese and English)

const { byCode } = require('../shared/hints');

class StudioError extends Error {
    constructor(code, zh, en, details = '') {
        super(en || code);
        this.code = code;
        this.zh = zh || en;
        this.en = en;
        this.details = details;
    }
}
const studioOpen = () => new StudioError('studio-open', 'Ybtianke Studio 已打开，它会自己解压这些 ZIP。', 'Ybtianke Studio is open; it unpacks these ZIPs itself.');

const noStudio = () => new StudioError('no-studio', byCode('no-studio').zh, byCode('no-studio').en);
/** Moved or removed since the list was drawn */
const noShot = () => new StudioError('no-shot', '这个镜头已经不在 Studio 里。', 'This shot is not in Studio any more.');

module.exports = { StudioError, studioOpen, noStudio, noShot };
