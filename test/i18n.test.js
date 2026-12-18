'use strict';

// Every word the window asks for by its key (t('chat.Messages.reply')) is there in English and in Chinese: a missing one shows
// the bare key to the person. Keys built from parts (t(`calls.error.${code}`)) are not read here.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src', 'renderer', 'src');
const LOCALES = path.join(SRC, 'shared', 'i18n', 'locales');

function files(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) return e.name === 'locales' ? [] : files(p);
        return /\.(ts|tsx)$/.test(e.name) ? [p] : [];
    });
}

/** The words of one language: the main file, and each page's own file under page.<name> */
function words(lang) {
    const tree = JSON.parse(fs.readFileSync(path.join(LOCALES, `${lang}.json`), 'utf8'));
    const pages = path.join(LOCALES, 'page', lang);
    tree.page = tree.page || {};
    for (const f of fs.existsSync(pages) ? fs.readdirSync(pages) : []) {
        if (f.endsWith('.json')) tree.page[f.slice(0, -5)] = { ...(tree.page[f.slice(0, -5)] || {}), ...JSON.parse(fs.readFileSync(path.join(pages, f), 'utf8')) };
    }
    return tree;
}

const find = (tree, key) => key.split('.').reduce((at, part) => (at && typeof at === 'object' ? at[part] : undefined), tree);

function usedKeys() {
    const out = new Map();
    for (const file of files(SRC)) {
        // not in comments (the examples there are not real keys)
        const text = fs.readFileSync(file, 'utf8').split('\n').filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line)).join('\n');
        for (const m of text.matchAll(/(?<![\w.])t\(\s*'([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+)'/g)) {
            if (!out.has(m[1])) out.set(m[1], path.relative(SRC, file));
        }
    }
    return out;
}

test('every key the window uses is there in English and in Chinese', () => {
    const used = usedKeys();
    assert.ok(used.size > 100, `only ${used.size} keys found: the search is wrong`);
    for (const lang of ['en', 'zh']) {
        const tree = words(lang);
        const missing = [...used].filter(([key]) => typeof find(tree, key) !== 'string').map(([key, file]) => `${key} (${file})`);
        assert.deepEqual(missing, [], `missing in ${lang}`);
    }
});
