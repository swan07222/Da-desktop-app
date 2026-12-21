// @ts-check
'use strict';

// The main process's own log, logs/main.log in the app's data (the last 1 MB, the one before as main.log.old): errors nothing
// caught and failed updates, scrubbed as error reports are (no home folder, addresses, tokens, e-mail addresses). No Electron here.

const fs = require('fs');
const path = require('path');
const { scrub } = require('./reporter');

const MOST_BYTES = 1024 * 1024;

function createLog(file, { home = '', most = MOST_BYTES, clock = () => new Date() } = {}) {
    return {
        file,
        /** One line: kind, then the error's message and stack (or any text), scrubbed */
        write(kind, err) {
            const text = err && err.stack ? String(err.stack) : err && err.message ? String(err.message) : String(err);
            const line = `${clock().toISOString()} ${scrub(kind, { home }).replace(/[\r\n]/g, ' ').slice(0, 40)} ${scrub(text, { home }).replace(/\r?\n/g, '\n    ')}\n`;
            try {
                fs.mkdirSync(path.dirname(file), { recursive: true });
                if ((fs.statSync(file, { throwIfNoEntry: false })?.size || 0) > most) fs.renameSync(file, `${file}.old`);
                fs.appendFileSync(file, line);
                return true;
            } catch (_) {
                return false; // nowhere to write
            }
        }
    };
}

module.exports = { createLog };
