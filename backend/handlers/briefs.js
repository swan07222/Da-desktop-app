// @ts-check
'use strict';

// The window asks: briefs.* (the client's briefs, for team leads)

const fs = require('fs');
const path = require('path');
const { validId } = require('../shared/rules');
const { safeName } = require('../transfers/files');
const { multipart, streamed, tooLarge } = require('../net/upload');

module.exports = (ctx) => {
    const { api, send, pickFile, startDownload, need, str, calls } = ctx;
    return {
        'briefs.list': () => api.page('/briefs'),
        'briefs.get': (id) => { need(validId(id)); return api.page(`/briefs/${encodeURIComponent(id)}`); },
        'briefs.feedback': (id, text) => {
            need(validId(id) && typeof text === 'string' && text.trim());
            return api.form(`/briefs/${encodeURIComponent(id)}/feedback`, new URLSearchParams({ text: text.slice(0, 4000) }));
        },
        /**
         * Pick the team's sample and send it from disk ({ cancelled } when none was picked): 'brief-sample' { id, name, size } when it
         * starts, 'upload' { id: 'brief-<id>', loaded, total } as it goes; site.cancel('brief-<id>') stops it. maxMB: the site's limit
         */
        'briefs.sample': async (id, note, maxMB) => {
            need(validId(id) && (maxMB === undefined || Number(maxMB) > 0));
            const session = api.sessionSignal();
            const file = await pickFile();
            if (!file || session.aborted) return { cancelled: true };
            const name = path.basename(file);
            const { size } = fs.statSync(file);
            if (maxMB && size > maxMB * 1048576) throw tooLarge(maxMB * 1048576);
            const key = `brief-${id}`;
            const run = calls.start(key);
            try {
                send('brief-sample', { id, name, size });
                const out = streamed(multipart([{ name: 'note', value: str(note, 1000) }, { name: 'sample', filename: name, blob: await fs.openAsBlob(file) }]),
                    (loaded, total) => send('upload', { id: key, loaded, total }));
                return await api.form(`/briefs/${encodeURIComponent(id)}/sample`, out.body, { headers: out.headers, timeoutMs: 60 * 60e3, signal: run.signal ? AbortSignal.any([session, run.signal]) : session });
            } finally { run.end(); }
        },
        'briefs.file': (id, kind, idx, name) => {
            need(validId(id) && ['docs', 'demoVideos', 'demoResults', 'samples'].includes(kind) && Number.isSafeInteger(idx) && idx >= 0);
            return startDownload({ urlPath: `/briefs/${encodeURIComponent(id)}/file/${kind}/${idx}?dl=1`, name: '', fallbackName: safeName(str(name, 200), 'file') });
        },
    };
};
