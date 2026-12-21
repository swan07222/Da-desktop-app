import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/Root';
import { installNet } from './app/net';
import { startTheme } from './features/settings/theme';

// the site's fetch / XMLHttpRequest calls go through the main process (core/net.ts) before any page runs
installNet();
startTheme();
// an error in the window goes to the main process, which sends it on only when "Send error reports" is on (a few per run)
let told = 0;
const report = (message: string, stack = '') => {
    if (told >= 5 || !message) return;
    told += 1;
    void window.m3d?.invoke('app.reportError', { message: message.slice(0, 1000), stack: stack.slice(0, 4000) }).catch(() => {});
};
window.addEventListener('error', (e) => report(String(e.message || ''), String((e.error as Error | undefined)?.stack || '')));
window.addEventListener('unhandledrejection', (e) => { const r = e.reason as Error | undefined; report(String(r?.message || r || ''), String(r?.stack || '')); });
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
