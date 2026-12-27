// @ts-check
'use strict';

// Small helpers the main process's handlers share (no Electron here): checking what the window sent, the words of an
// error the window shows, and a file as a form for the site

const fs = require('fs');
const path = require('path');
const { ApiError } = require('../net/api');
const { hintOf } = require('./hints');

const need = (ok, what = 'bad request') => { if (!ok) throw new ApiError(400, 'bad-request', what); };
/** A day (YYYY-MM-DD) */
const DAY_RE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const str = (v, max = 4000) => (typeof v === 'string' ? v.slice(0, max) : '');
/** words for an ApiError the window shows as they are */
const said = (status, code, zh, en) => Object.assign(new ApiError(status, code, en), { zh, en });

/**
 * Opened by Windows (shell.openPath answers '' or what went wrong; shell.openExternal rejects): a failure becomes words the
 * window shows, never a silent nothing
 */
async function opened(open, target) {
    let problem = '';
    try { problem = String((await open(target)) || ''); } catch (e) { problem = String(e && e.message || e || 'failed'); }
    if (problem) throw said(500, 'open-failed', `Windows 没能打开它：${problem.slice(0, 200)}`, `Windows could not open it: ${problem.slice(0, 200)}`);
    return true;
}

/**
 * A failed transfer, for the window (one note at the end; the retries before it are quiet): hint, what went wrong and what to do in both
 * languages; or text, the site's own reason for its refusal. Never a code, a status or what a system said: those are for the log
 */
function failed(err) {
    const hint = err && err.zh && err.en ? { zh: err.zh, en: err.en } : hintOf(err);
    return { text: hint.en ? '' : String(err.message), hint, status: (err && err.status) || 0 };
}
/** The same in one language, for a notification of Windows */
const errorText = (err, lang) => { const f = failed(err); return f.text || f.hint[lang === 'en' ? 'en' : 'zh']; };

async function fileForm(fields, field, file) {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null && v !== '') form.append(k, String(v));
    const blob = await fs.openAsBlob(file);
    form.append(field, blob, path.basename(file));
    return form;
}

module.exports = { need, DAY_RE, str, said, opened, errorText, failed, fileForm };
