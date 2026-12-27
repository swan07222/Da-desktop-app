// @ts-check
'use strict';

// Ybtianke Studio seen from the app: the live task situation (now.json, shared while signed in), Studio started or closed,
// and opening Studio on a shot (one Blender only; 'studio-opening' until its window is there)

const fs = require('fs');
const path = require('path');
const { said } = require('../shared/helpers');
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
    const nowState = () => ({ now: nowValue, open: studio.running() && !studio.unsure(), signedIn: activeAccount(), shared: nowShare.shared() });
    const sendNow = () => send('studio-now', nowState());
    let studioWasOpen = false;
    /** Studio started or closed (its process ended, or an earlier one is gone): { studioOpen } follows */
    function lookAtStudio() {
        if (studio.unsure()) return; // (asked of Windows at this moment: the next look knows)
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
        const here = target && target !== 'practice' && !target.includes('/') ? studio.list().shots.find((x) => x.package === target) : null;
        if (here && here.lacks === 'blend') {
            throw said(409, 'no-blend', '这个镜头还没有起始 Blender 文件。请先添加它，再在 Studio 里打开。', 'This shot has no Blender file to start from yet. Add it, then open the shot in Studio.');
        }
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
        const started = Boolean(out && out.started && out.pid);
        const timer = setInterval(() => {
            const end = (state) => { clearInterval(timer); send('studio-opening', { package: target, state }); };
            if (started && !studio.running()) return end('failed');
            // Studio itself says so: it took the shot (open.json is gone), or Blender's window runs (Studio's heartbeat names it).
            // Not the window's title: Windows has its own word for "none" in each language
            const ready = target ? !fs.existsSync(openFile) || (started && Boolean(studio.live())) : !started || Boolean(studio.live());
            if (ready) return end('ready');
            if (Date.now() - since > 180_000) end('slow');
        }, 700);
        openingTimer = timer;
    }

    /** Studio's now.json changed (studio.watch): kept, shared, sent to the window */
    function watched(now) { nowValue = now; if (now && now.package) lastPackage = now.package; nowShare.update(now); sendNow(); }

    return { nowShare, nowState, sendNow, lookAtStudio, openShot, watched, studioOpen: () => studioWasOpen };
}

module.exports = { createStudioOpen };
