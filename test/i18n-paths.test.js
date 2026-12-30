'use strict';

// The window's words: the lookups in i18n.ts must use the same paths as its import.meta.glob keys. In 1.1.3 the globs said
// './locales/' and the lookups '../locales/', so no words loaded and every label showed its key (chat.dialogs.searchTeamsOrNames).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const DIR = path.join(__dirname, '..', 'frontend', 'src', 'shared', 'i18n');

test('locale lookups match the glob paths, and the files are there', () => {
    const text = fs.readFileSync(path.join(DIR, 'i18n.ts'), 'utf8');
    const globs = [...text.matchAll(/import\.meta\.glob(?:<[^>]*>)?\(\s*'([^']+)'/g)].map((m) => m[1]);
    assert.ok(globs.length >= 2, 'the core and page globs');
    for (const g of globs) assert.ok(g.startsWith('./locales/'), g);
    const looked = [...text.matchAll(/`(\.{1,2}\/locales\/[^`]*)`/g)].map((m) => m[1]);
    assert.ok(looked.length >= 3, 'the lookups');
    for (const l of looked) assert.ok(l.startsWith('./locales/'), `lookup ${l} does not match the globs`);
    for (const lang of ['en', 'zh']) {
        const words = JSON.parse(fs.readFileSync(path.join(DIR, 'locales', `${lang}.json`), 'utf8'));
        assert.equal(typeof words.chat.dialogs.searchTeamsOrNames, 'string', lang);
    }
});
