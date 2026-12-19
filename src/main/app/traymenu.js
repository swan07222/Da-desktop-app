// @ts-check
'use strict';

// The tray's right-click menu as a small window of the app's own, not Windows' menu: Windows keeps an empty column on the
// left of every menu (for checkmarks and icons), so the words sat far to the right. Plain HTML with no script: each item is a
// link the main process catches (will-navigate) and runs; Escape or a click elsewhere closes it.

const { BrowserWindow, nativeTheme, screen } = require('electron');

const ROW = 34;
const LINE = 9;
const PAD = 6;
const WIDTH = 248;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** items: () => [{ label, click, checked?, muted? } | { type: 'separator' }] */
function createTrayMenu({ items }) {
    let win = null;
    let shown = [];

    function page(list, dark) {
        const c = dark
            ? { bg: '#2b2b2b', fg: '#f2f2f2', muted: '#a8a8a8', hover: '#3d3d3d', line: '#444', edge: '#555' }
            : { bg: '#ffffff', fg: '#1f1f1f', muted: '#6b6b6b', hover: '#f0f0f0', line: '#e3e3e3', edge: '#d0d0d0' };
        const rows = list.map((it, i) => (it.type === 'separator'
            ? '<hr>'
            : `<a href="ybtray:${i}" class="${it.muted ? 'muted' : ''}"><span>${esc(it.label)}</span>${it.checked === undefined ? '' : `<b>${it.checked ? '✓' : ''}</b>`}</a>`)).join('');
        return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
*{box-sizing:border-box;margin:0}
html,body{height:100%;overflow:hidden;background:${c.bg};color:${c.fg};font:13px "Segoe UI","Microsoft YaHei UI",sans-serif;user-select:none}
body{border:1px solid ${c.edge};border-radius:8px;padding:${PAD - 1}px 0}
a{display:flex;align-items:center;justify-content:space-between;height:${ROW}px;margin:0 5px;padding:0 12px;border-radius:5px;color:inherit;text-decoration:none;cursor:default;white-space:nowrap}
a span{overflow:hidden;text-overflow:ellipsis}
a:hover,a:focus{background:${c.hover};outline:none}
a.muted{color:${c.muted}}
b{font-weight:600;margin-left:12px}
hr{border:0;border-top:1px solid ${c.line};margin:4px 0}
</style></head><body>${rows}</body></html>`;
    }

    function close() {
        if (win && !win.isDestroyed()) win.destroy();
        win = null;
    }

    /** Open the menu at the pointer (the tray icon), kept inside the screen's work area */
    function open() {
        close();
        shown = items();
        const height = PAD * 2 + shown.reduce((h, it) => h + (it.type === 'separator' ? LINE : ROW), 0);
        const at = screen.getCursorScreenPoint();
        const area = screen.getDisplayNearestPoint(at).workArea;
        const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
        const x = clamp(at.x - Math.round(WIDTH / 2), area.x, area.x + area.width - WIDTH);
        const y = clamp(at.y - height >= area.y ? at.y - height : at.y, area.y, area.y + area.height - height);
        win = new BrowserWindow({
            x, y, width: WIDTH, height, show: false, frame: false, resizable: false, movable: false, minimizable: false, maximizable: false,
            skipTaskbar: true, alwaysOnTop: true, focusable: true, transparent: false, backgroundColor: nativeTheme.shouldUseDarkColors ? '#2b2b2b' : '#ffffff',
            webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, spellcheck: false }
        });
        const me = win;
        me.setMenu(null);
        me.webContents.on('will-navigate', (e, url) => {
            e.preventDefault();
            const m = /^ybtray:(\d+)$/.exec(url);
            const it = m && shown[Number(m[1])];
            close();
            if (it && it.click) it.click();
        });
        me.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        me.webContents.on('before-input-event', (e, input) => { if (input.type === 'keyDown' && input.key === 'Escape') close(); });
        me.on('blur', () => { if (win === me) close(); });
        me.once('ready-to-show', () => { if (win === me) { me.show(); me.focus(); } });
        me.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page(shown, nativeTheme.shouldUseDarkColors))}`);
    }

    /** New words or state while it is open: redrawn where it is (its bottom edge stays put) */
    function refresh() {
        if (!win || win.isDestroyed()) return;
        shown = items();
        const height = PAD * 2 + shown.reduce((h, it) => h + (it.type === 'separator' ? LINE : ROW), 0);
        const b = win.getBounds();
        win.setBounds({ x: b.x, y: b.y + b.height - height, width: WIDTH, height });
        win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page(shown, nativeTheme.shouldUseDarkColors))}`);
    }

    return { open, close, refresh, isOpen: () => Boolean(win && !win.isDestroyed()) };
}

module.exports = { createTrayMenu };
