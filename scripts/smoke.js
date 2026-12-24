// @ts-check
'use strict';

// Smoke check of the real window: node scripts/smoke.js [--exe dist/win-unpacked/Ybtianke.exe] [--no-build]
// Starts the app (from the source, with a fresh profile in a temporary folder, or a built exe), once in English and once in
// Chinese, reads the window's text through the DevTools protocol and fails when the window shows no words, shows a word key
// instead of words (the 1.1.2/1.1.3 fault: "chat.ChatList.searchChats") or logs an error. No account is needed: it checks the
// first page the app shows (Sign in / Join). A built exe ignores MODEL3D_USER_DATA, so run --exe on a
// computer where the app is not open (it would take the open app's place).

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i < 0 ? null : (args[i + 1] || ''); };
const exe = flag('--exe');
const WAIT_MS = 45_000;
/** A word key: two or more dotted parts with a capital in the middle part, as the locale files' keys are (core.App.loading) */
const KEY = /\b[a-z][a-zA-Z]*\.[A-Z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*\b/;
const WORDS = { 'en-US': /\b(?:Sign in|Settings|Continue)\b/, 'zh-CN': /[\u4e00-\u9fff]{2,}/ };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function evaluate(port, expression) {
    const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const page = list.find((t) => t.type === 'page' && !String(t.url).startsWith('devtools:') && !String(t.url).startsWith('data:'));
    if (!page) return null;
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    try {
        ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
        const msg = await new Promise((r) => { ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) r(m); }; });
        return msg.result && msg.result.result ? msg.result.result.value : null;
    } finally { ws.close(); }
}

async function run(lang) {
    const port = 9400 + Math.floor(Math.random() * 500);
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ybtianke-smoke-'));
    // the window's language is the app's own setting (Settings → Language), not Windows'
    fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ lang: lang === 'en-US' ? 'en' : 'zh' }));
    const bin = exe ? path.resolve(exe) : require(path.join(root, 'node_modules', 'electron'));
    const argv = [...(exe ? [] : ['.']), `--remote-debugging-port=${port}`];
    const errors = [];
    const started = Date.now();
    let debuggerAt = 0;
    const child = spawn(bin, argv, { cwd: root, env: { ...process.env, MODEL3D_USER_DATA: profile, MODEL3D_DOCUMENTS: path.join(profile, 'Documents'), ELECTRON_ENABLE_LOGGING: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    const listen = (d) => {
        if (String(d).includes('DevTools listening on')) debuggerAt = Date.now();
        for (const line of String(d).split('\n')) {
            if (/Uncaught|TypeError|ReferenceError|Failed to load/.test(line)) errors.push(line.trim().slice(0, 300));
        }
    };
    child.stdout.on('data', listen);
    child.stderr.on('data', listen);
    let text = '';
    let words = null;
    try {
        const end = Date.now() + WAIT_MS;
        while (Date.now() < end) {
            await sleep(1000);
            if (child.exitCode !== null) throw new Error(`the app quit (code ${child.exitCode}): is it already open?`);
            try { text = String(await evaluate(port, 'document.body ? document.body.innerText : ""') || ''); } catch (_) { text = ''; }
            try { words = await evaluate(port, 'globalThis.__ybtiankeWords ? globalThis.__ybtiankeWords() : null'); } catch (_) { words = null; }
            if (WORDS[lang].test(text) && words && words.count > 0 && !/loading|加载中/i.test(text.slice(0, 40))) break;
        }
        const readyAt = Date.now();
        console.log(lang, 'debugger', debuggerAt ? (debuggerAt - started) + 'ms' : 'unobserved',
            'window check', (readyAt - started) + 'ms');
        // Only the source run has a disposable profile. Exercise the real preload, IPC and settings store.
        if (!exe && words) {
            const entry = await evaluate(port, `(async () => {
                const get = selector => document.querySelector(selector);
                const paint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                if (!get('.dk-signin input[name=password]') || get('.dk-studio, .dk-tasks')) return 'Wrong first screen';
                if (!get('.entry-scene img')?.naturalWidth || !get('.dk-start img')?.naturalWidth) return 'Missing entry artwork';
                if (get('.dk-start').getBoundingClientRect().height) return 'Startup screen still visible';
                const submit = get('.dk-signin button[type=submit]');
                const email = get('.dk-signin input[name=email]');
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(email, 'someone');
                email.dispatchEvent(new Event('input', { bubbles: true }));
                await paint();
                if (!submit.isConnected) return 'The sign-in button is made again on every change (it loses focus and clicks)';
                get('.entry-options button:last-child').click();
                await paint();
                if (!get('input[name=name]') || !get('textarea[name=note]') || !get('input[type=email]')) return 'Join form unavailable';
                get('.entry-options button:first-child').click();
                await paint();
                get('.entry-alt').click();
                await paint();
                if (!get('input[type=email]') || get('input[name=password]')) return 'Email sign-in unavailable';
                get('.dk-signin footer button').click();
                await paint();
                if (!get('.dk-studio')) return 'Offline Studio unavailable';
                get('.dk-top .btn-primary').click();
                await paint();
                if (!get('.dk-signin input[name=password]')) return 'Cannot return to sign-in';
                return 'ok';
            })()`);
            if (entry !== 'ok') errors.push(entry || 'Entry flow failed');
            const controls = await evaluate(port, `(async () => {
                const ask = window.m3d.invoke;
                const before = (await ask('app.info')).transferLimit;
                await ask('transfer.limit', 3);
                const changed = (await ask('app.info')).transferLimit;
                const history = await ask('transfer.history');
                const missing = await ask('transfer.pause', '0123456789ab', true);
                return before === 2 && changed === 3 && history.length === 0 && missing === false;
            })()`);
            if (controls !== true) errors.push('Transfer controls failed in the temporary profile');
            const { DatabaseSync } = require('node:sqlite');
            const db = new DatabaseSync(path.join(profile, 'desktop.sqlite'), { readOnly: true });
            try {
                const read = db.prepare('SELECT value FROM settings WHERE key = ?');
                if (read.get('lang')?.value !== JSON.stringify(lang === 'en-US' ? 'en' : 'zh') ||
                    read.get('transferLimit')?.value !== '3') errors.push('SQLite profile migration or write failed');
            } finally { db.close(); }
        }
    } finally {
        child.kill();
        await sleep(500);
        try { fs.rmSync(profile, { recursive: true, force: true }); } catch (_) { /* the app may still hold a file */ }
    }
    const problems = [];
    // the locale files' words (most pages but the first take theirs from them): loaded, and a known one is words, not its key
    const want = lang === 'en-US' ? 'Search chats' : '搜索';
    if (!words || words.count < 300) problems.push(`the window's words did not load (${words ? words.count : 'no'} words)`);
    else if (!String(words.probe).includes(want)) problems.push(`"chat.ChatList.searchChats" shows as "${words.probe}"`);
    if (!WORDS[lang].test(text)) problems.push('no words in the window');
    const key = text.match(KEY);
    if (key) problems.push(`a word key is shown: ${key[0]}`);
    problems.push(...errors.map((e) => `error: ${e}`));
    return { lang, problems, count: words ? words.count : 0, sample: text.replace(/\s+/g, ' ').trim().slice(0, 120) };
}

(async () => {
    if (!exe && flag('--no-build') === null) {
        // the window as it ships (minified), not the development bundle
        require('child_process').execFileSync(process.execPath, [path.join(__dirname, 'build-renderer.js')], { cwd: root, stdio: 'inherit' });
    }
    let failed = false;
    for (const lang of ['en-US', 'zh-CN']) {
        const r = await run(lang);
        console.log(`${r.problems.length ? 'FAIL' : 'ok  '} ${lang}: ${r.count} words; ${r.sample}`);
        for (const p of r.problems) console.log(`     ${p}`);
        if (r.problems.length) failed = true;
    }
    process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(`smoke: ${err.message}`); process.exit(1); });
