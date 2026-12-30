'use strict';

// The window's colours (frontend/css/base.css): black, white and greys with a little blue in both themes, each text readable on its fill

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', 'frontend');
const css = fs.readFileSync(path.join(root, 'css', 'base.css'), 'utf8');
const tokens = (block) => Object.fromEntries([...block.matchAll(/--(c-[\w-]+):\s*(#[0-9a-f]{3,6})\b/gi)].map((m) => [m[1], m[2]]));
const light = tokens(/:root \{([\s\S]*?)\n\}/.exec(css)[1]);
const dark = { ...light, ...tokens(/html\[data-theme="dark"\] \{([\s\S]*?)\n\}/.exec(css)[1]) };

const rgb = (hex) => (hex.length === 4 ? [...hex.slice(1)].map((c) => c + c) : hex.slice(1).match(/../g)).map((x) => parseInt(x, 16));
function luminance(hex) {
    const [r, g, b] = rgb(hex).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

for (const [name, c] of Object.entries({ light, dark })) {
    test(`theme ${name}: main buttons are the ink, review and what is selected blue, and what stands on them can be read`, () => {
        for (const key of ['c-act', 'c-act-ink', 'c-act-hover']) {
            const [r, g, b] = rgb(c[key]);
            assert.ok(b >= g && g >= r && b - r <= 32, `${key} ${c[key]} is the ink, no bright colour`);
        }
        for (const [text, fill] of [['c-act-ink', 'c-act'], ['c-act-ink', 'c-act-hover'], ['c-on-ink', 'c-blue'], ['c-text', 'c-selected'], ['c-text-2', 'c-selected'], ['c-muted', 'c-selected'], ['c-ink', 'c-on-ink-act'], ['c-on-ink-act', 'c-ink']]) {
            assert.ok(contrast(c[text], c[fill]) >= 4.5, `${text} on ${fill}: ${contrast(c[text], c[fill]).toFixed(2)}`);
        }
        for (const mark of ['c-act', 'c-blue']) for (const ground of ['c-surface', 'c-bg', 'c-selected']) assert.ok(contrast(c[mark], c[ground]) >= 3, `${mark} on ${ground}`);
        for (const key of ['c-blue', 'c-selected', 'c-on-ink-act']) { const [r, g, b] = rgb(c[key]); assert.ok(b > g && g > r, `${key} ${c[key]} is a blue`); }
    });
}

test('in review is the blue in both themes, and buttons never are; what waits is counted on the red in one rule', () => {
    assert.deepEqual(css.match(/--c-review:[^;]*/g), ['--c-review: var(--c-blue)']);
    const all = ['base', 'chat', 'desk'].map((f) => fs.readFileSync(path.join(root, 'css', `${f}.css`), 'utf8')).join('\n');
    for (const part of ['.btn-primary', '.ch-send']) {
        const rule = all.split('\n').find((l) => l.startsWith(`${part} {`));
        assert.match(rule, /background: var\(--c-act\)/, part);
    }
    const badges = [...all.matchAll(/([^{}]*\.n-badge[^{}]*)\{([^{}]*)\}/g)].filter(([, , rule]) => /background|(?<!-)color:|(?<!-)height|font/.test(rule));
    assert.equal(badges.length, 1, 'no page, state or place changes its look');
    assert.match(badges[0][2], /background: var\(--c-red\)/);
});

test('no yellow is left in the style sheets, apart from warnings and festival art', () => {
    const files = [];
    const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.css')) files.push(p); } };
    walk(path.join(root, 'css'));
    walk(path.join(root, 'src'));
    const found = [];
    for (const file of files.filter((f) => path.basename(f) !== 'FestivalBanner.css')) {
        for (const line of fs.readFileSync(file, 'utf8').split('\n').filter((l) => !/^\s*--c-warn/.test(l))) {
            for (const [hex] of line.matchAll(/#(?:[0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-z-])/gi)) {
                const [r, g, b] = rgb(hex);
                const most = Math.max(r, g, b);
                const range = most - Math.min(r, g, b);
                const hue = most === r && range ? 60 * ((g - b) / range) : 0;
                if (range / (most || 1) > 0.1 && hue >= 35 && hue <= 65) found.push(`${path.basename(file)}: ${hex}`);
            }
        }
    }
    assert.deepEqual(found, []);
});
