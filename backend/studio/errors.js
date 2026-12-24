// @ts-check
'use strict';

// What can go wrong with Studio, in words the window shows as they are (Chinese and English)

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

const noStudio = () => new StudioError('no-studio', '没有安装 Ybtianke Studio。', 'Ybtianke Studio is not installed.');

module.exports = { StudioError, studioOpen, noStudio };
