// @ts-check
'use strict';

// The window asks: briefs.* (the client's briefs, for team leads)

const fs = require('fs');
const path = require('path');
const { validId } = require('../shared/rules');
const { safeName } = require('../transfers/files');
const { fileForm } = require('../shared/helpers');

module.exports = (ctx) => {
    const { api, send, pickFile, startDownload, need, str } = ctx;
    return {
        'briefs.list': () => api.page('/briefs'),
        'briefs.get': (id) => { need(validId(id)); return api.page(`/briefs/${encodeURIComponent(id)}`); },
        'briefs.feedback': (id, text) => {
            need(validId(id) && typeof text === 'string' && text.trim());
            return api.form(`/briefs/${encodeURIComponent(id)}/feedback`, new URLSearchParams({ text: text.slice(0, 4000) }));
        },
        'briefs.sample': async (id, note) => {
            need(validId(id));
            const session = api.sessionSignal();
            const file = await pickFile();
            if (!file || session.aborted) return { cancelled: true };
            send('brief-sample', { id, name: path.basename(file), size: fs.statSync(file).size });
            const form = await fileForm({ note: str(note, 1000) }, 'sample', file);
            return api.form(`/briefs/${encodeURIComponent(id)}/sample`, form, { timeoutMs: 60 * 60e3, signal: session });
        },
        'briefs.file': (id, kind, idx, name) => {
            need(validId(id) && ['docs', 'demoVideos', 'demoResults', 'samples'].includes(kind) && Number.isSafeInteger(idx) && idx >= 0);
            return startDownload({ urlPath: `/briefs/${encodeURIComponent(id)}/file/${kind}/${idx}?dl=1`, name: '', fallbackName: safeName(str(name, 200), 'file') });
        },
    };
};
