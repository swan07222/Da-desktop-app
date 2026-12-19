// @ts-check
'use strict';

// Ybtianke Studio seen from the app: the live task situation (now.json, shared while signed in), Studio started or closed,
// and opening Studio on a shot (one Blender only; 'studio-opening' until its window is there)

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { createNowShare } = require('./nowshare');

function createStudioOpen(ctx) {
    const { api, studio, send, activeAccount } = ctx;
    // ---------- The live task situation (now.json → POST /api/v1/app/now, only while signed in) ----------
    let nowValue = null;
    const nowShare = createNowShare({
        post: (body) => api.post('/api/v1/app/now', body, { timeoutMs: 15_000 }),
        siteOf: (pkg) => studio.siteOf(pkg),
        signedIn: activeAccount,
        onSent: () => sendNow()
    });
    const nowState = () => ({ now: nowValue, open: studio.running(), signedIn: activeAccount(), shared: nowShare.shared() });
    const sendNow = () => send('studio-now', nowState());
    let studioWasOpen = false;
    /** Studio started or closed (its process ended, or an earlier one is gone): { studioOpen } follows */
    function lookAtStudio() {
        const open = studio.running();
        if (open === studioWasOpen) return;
        studioWasOpen = open;
        nowShare.studio(open);
        sendNow();
        send('studio', { running: open, changed: true });
        ctx.refreshTray();
        if (!open) studioClosed();
    }

    /**
     * Blender closed: the app comes to the front on the shot that was open, with what to do next ('open' { screen, taskId,
     * package, next: 'upload' | 'fix' | 'check' | 'open' | 'done' })
     */
    let lastPackage = '';
    function studioClosed() {
        const pkg = lastPackage;
        lastPackage = '';
        if (!pkg) return;
        const shot = studio.list().shots.find((x) => x.package === pkg) || null;
        const site = shot && shot.site;
        const next = !shot ? 'open' : shot.handedIn ? 'done' : shot.status === 'ready' ? 'upload' : shot.status === 'problems' ? 'fix' : shot.status === 'working' ? 'check' : 'open';
        ctx.show();
        send('open', { screen: site && activeAccount() ? 'tasks' : 'studio', taskId: site ? site.taskId : '', package: pkg, next });
    }

    /**
     * Open Studio on a shot. Blender already open on another shot: { askSwitch: true, current } (the window asks "Switch to
     * this shot?" and asks again with { switch: true }); never a second Blender. While it starts: 'studio-opening'
     * { package, state: 'starting' | 'ready' | 'slow' | 'failed' } until Blender's window is there (or Studio took the shot)
     */
    async function openShot(pkg, o = {}) {
        const target = String(pkg || '');
        const now = studio.running() ? studio.readNow() : null;
        const current = (now && now.package) || '';
        const wanted = target.includes('/') ? target.split('/').pop() : target;
        if (current && wanted && wanted !== 'practice' && current !== wanted && !(o && o.switch)) return { askSwitch: true, current, started: false };
        send('studio-opening', { package: target, state: 'starting' });
        let out;
        try {
            out = await studio.open(target, o && o.problem === true ? { problem: true } : null);
        } catch (err) {
            send('studio-opening', { package: target, state: 'failed', ...(err.zh ? { zh: err.zh, en: err.en } : {}) });
            throw err;
        }
        lookAtStudio();
        watchOpening(target, out);
        return out;
    }
    let openingTimer = null;
    function watchOpening(target, out) {
        clearInterval(openingTimer);
        const since = Date.now();
        const openFile = path.join(studio.settings, 'open.json');
        let looking = false; // one look at a time: tasklist can take seconds on a busy PC
        const timer = setInterval(async () => {
            if (looking) return;
            looking = true;
            try {
            let ready = false;
            if (out && out.started && out.pid) {
                if (!studio.running()) { clearInterval(timer); send('studio-opening', { package: target, state: 'failed' }); return; }
                try {
                    // the window title is "N/A" until Blender's window is there
                    const line = await new Promise((resolve, reject) => execFile('tasklist', ['/V', '/FI', `PID eq ${out.pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 5000 }, (err, stdout) => (err ? reject(err) : resolve(stdout))));
                    const cells = line.trim().split('","');
                    ready = cells.length > 8 && !/^N\/A"?$/i.test(cells[cells.length - 1].replace(/"$/, ''));
                } catch (_) { ready = false; }
            } else {
                // Blender was open already: ready once Studio took the shot (it removes open.json)
                ready = !target || !fs.existsSync(openFile);
            }
            // another shot was opened while tasklist ran: this watcher is over and says nothing
            if (timer !== openingTimer) { clearInterval(timer); return; }
            if (ready) { clearInterval(timer); send('studio-opening', { package: target, state: 'ready' }); return; }
            if (Date.now() - since > 180_000) { clearInterval(timer); send('studio-opening', { package: target, state: 'slow' }); }
            } finally { looking = false; }
        }, 1500);
        openingTimer = timer;
    }

    /** Studio's now.json changed (studio.watch): kept, shared, sent to the window */
    function watched(now) { nowValue = now; if (now && now.package) lastPackage = now.package; nowShare.update(now); sendNow(); }

    return { nowShare, nowState, sendNow, lookAtStudio, openShot, watched, studioOpen: () => studioWasOpen };
}

module.exports = { createStudioOpen };
