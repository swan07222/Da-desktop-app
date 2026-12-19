// @ts-check
'use strict';

// Bundles the window into src/renderer/dist: esbuild makes app.js of src/renderer/src (an ES module) and splits what is
// loaded later into dist/c/*.js (the call library, pages loaded by import()): the window starts with what its first screen
// needs. Everything is in the app; nothing is fetched from the network. And the style sheets are laid out the way the website serves its own:
//   dist/styles.css            css/base.css (every screen; the website's look: colours, fonts)
//   dist/static/css/<name>.css the other website sheets in css/ (chat, org, account, auth), linked per screen (core/App.tsx)
//   dist/window.css            the React parts' sheets (app.css, transfers.css) and the app's own layout (css/desk.css), last
// node scripts/build-renderer.js [--dev]

const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const R = path.join(ROOT, 'src', 'renderer');
const SRC = path.join(R, 'src');
const OUT = path.join(R, 'dist');

/** a glob of Vite's import.meta.glob ('../pages/**\/*.tsx', '../locales/page/*\/*.json') as a RegExp on a relative path */
function globRe(glob) {
    let s = '';
    for (let i = 0; i < glob.length; i++) {
        const c = glob[i];
        if (c === '*' && glob[i + 1] === '*') { s += '.*'; i += glob[i + 2] === '/' ? 2 : 1; if (glob[i] === '/') s += '/?'; }
        else if (c === '*') s += '[^/]*';
        else s += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(`^${s}$`);
}

function listFiles(dir) {
    const out = [];
    const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p); else out.push(p);
        }
    };
    if (fs.existsSync(dir)) walk(dir);
    return out;
}

/**
 * Vite's import.meta.glob (the site's page and word files) for esbuild: an object of lazy imports, which esbuild bundles into
 * the one file. import.meta.env.DEV / MODE: production.
 */
const viteGlob = {
    name: 'vite-glob',
    setup(build) {
        build.onLoad({ filter: /\.[jt]sx?$/ }, (args) => {
            if (!args.path.startsWith(SRC)) return undefined;
            let text = fs.readFileSync(args.path, 'utf8');
            if (!text.includes('import.meta.')) return undefined;
            const dir = path.dirname(args.path);
            text = text.replace(/import\.meta\.glob(?:<[^>]*>)?\(\s*'([^']+)'\s*(?:,\s*(\{[^}]*\}))?\s*\)/g, (_m, glob, opts) => {
                const only = /import:\s*'default'/.test(opts || '') ? '.then((m) => m.default)' : '';
                const base = path.resolve(dir, glob.slice(0, glob.indexOf('*')));
                const re = globRe(glob);
                const files = listFiles(base)
                    .map((f) => {
                        let rel = path.relative(dir, f).split(path.sep).join('/');
                        if (!rel.startsWith('.')) rel = `./${rel}`;
                        return rel;
                    })
                    .filter((rel) => re.test(rel))
                    .sort();
                return `{${files.map((rel) => `${JSON.stringify(rel)}: () => import(${JSON.stringify(rel)})${only}`).join(', ')}}`;
            });
            text = text.replace(/import\.meta\.env\.DEV/g, 'false').replace(/import\.meta\.env\.MODE/g, '"production"');
            return { contents: text, loader: args.path.endsWith('x') ? 'tsx' : 'ts', resolveDir: dir };
        });
    }
};

async function buildRenderer({ dev = false } = {}) {
    fs.rmSync(OUT, { recursive: true, force: true });
    fs.mkdirSync(OUT, { recursive: true });
    const result = await esbuild.build({
        entryPoints: { app: path.join(SRC, 'main.tsx') },
        outdir: OUT,
        chunkNames: 'c/[name]-[hash]',
        bundle: true,
        format: 'esm',
        splitting: true,
        platform: 'browser',
        target: ['chrome140'],
        jsx: 'automatic',
        minify: !dev,
        sourcemap: dev ? 'inline' : false,
        legalComments: 'none',
        // the sheets the React parts import are put into window.css below
        loader: { '.css': 'empty' },
        define: { 'process.env.NODE_ENV': JSON.stringify(dev ? 'development' : 'production') },
        plugins: [viteGlob],
        logLevel: 'warning'
    });
    if (result.errors.length) throw new Error('The window did not build');
    fs.copyFileSync(path.join(R, 'index.html'), path.join(OUT, 'index.html'));
    const css = path.join(R, 'css');
    const sheet = (file) => `/* ${path.relative(R, file).split(path.sep).join('/')} */\n${fs.readFileSync(file, 'utf8')}`;
    fs.writeFileSync(path.join(OUT, 'styles.css'), sheet(path.join(css, 'base.css')));
    fs.mkdirSync(path.join(OUT, 'static', 'css'), { recursive: true });
    for (const f of fs.readdirSync(css)) {
        if (f.endsWith('.css') && f !== 'base.css' && f !== 'desk.css') fs.copyFileSync(path.join(css, f), path.join(OUT, 'static', 'css', f));
    }
    // the React parts' own sheets (app.css first, as the site links it last of all), then the app's
    const parts = listFiles(SRC).filter((f) => f.endsWith('.css') && path.basename(f) !== 'app.css').sort();
    fs.writeFileSync(path.join(OUT, 'window.css'), [path.join(SRC, 'app', 'app.css'), ...parts, path.join(css, 'desk.css')].map(sheet).join('\n'));
    for (const dir of ['img', 'fonts']) fs.cpSync(path.join(R, dir), path.join(OUT, dir), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'build', 'icon.png'), path.join(OUT, 'icon.png'));
    return OUT;
}

module.exports = { buildRenderer };

if (require.main === module) {
    buildRenderer({ dev: process.argv.includes('--dev') }).then((out) => {
        console.log(`Window built: ${path.relative(ROOT, out)}`);
    }, (err) => {
        console.error(err.message || err);
        process.exit(1);
    });
}
