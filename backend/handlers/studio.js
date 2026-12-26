// @ts-check
'use strict';

// The window asks: studio.* (Ybtianke Studio on this PC: shots, open, USB hand-in, updates, review copies, linking to tasks)

const fs = require('fs');
const path = require('path');
const { dialog, shell } = require('electron');
const { validId } = require('../shared/rules');
const { checkStudioUpdate, updateStudioFromSite } = require('../studio/siteupdate');
const { zipsOf } = require('../studio/repairs');
const { NAME_RE } = require('../shared/shots');
const { opened } = require('../shared/helpers');

module.exports = (ctx) => {
    const { api, settings, studio, studioRoot, review, send, T, lang, refusedSince, openShot, lookAtStudio, nowState, org, transferStart, need, str, said } = ctx;
    const closed = () => { if (studio.running()) throw said(409, 'studio-open', '请先关闭 Ybtianke Studio。', 'Close Ybtianke Studio first.'); };
    return {
        'studio.state': () => ({ ...studio.state(), error: ctx.studioError }),
        'studio.list': () => studio.listFresh(),
        /** Add shots: kind 'folder' (shot folders, or a folder of them, on a USB stick or a shared folder) or 'zip' */
        'studio.add': async (kind) => {
            const folders = kind === 'folder';
            const r = await dialog.showOpenDialog(ctx.win, {
                title: folders ? T().chooseShots : T().chooseShotZips,
                properties: folders ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections'],
                ...(folders ? {} : { filters: [{ name: T().zip, extensions: ['zip'] }] })
            });
            if (r.canceled || !r.filePaths.length) return { cancelled: true, added: [], there: [], skipped: [], errors: [] };
            // after the choice: the first set-up takes many seconds, and a button that shows nothing looks broken
            await studio.setup().catch(() => {});
            return studio.add(r.filePaths);
        },
        /** Open Studio, on this shot ('' for the shot list, 'practice' for the practice shot); { problem: true }: on the shot's first problem */
        'studio.open': async (pkg, o) => openShot(str(pkg, 120), { switch: Boolean(o && o.switch), problem: Boolean(o && o.problem) }),
        'studio.drives': async () => (await studio.helper('drives')).drives || [],
        /** Copy the passed ZIPs not handed in yet (or this shot's) onto a USB stick, Studio's way */
        'studio.handIn': async (drive, pkg) => {
            need(/^[A-Z]:\\?$/i.test(String(drive || '')) && (!pkg || NAME_RE.test(String(pkg))));
            const out = await studio.helper('hand-in', String(drive).slice(0, 2), ...(pkg ? [String(pkg)] : []));
            send('studio', { changed: true });
            return out;
        },
        /**
         * Remove a shot from the list: its folder in jobs/ (and its ZIPs there, a repair's too) goes to the Recycle Bin, so it can be
         * restored; never while Studio is open. Its handed-in ZIP in finished/ stays.
         */
        'studio.remove': async (pkg) => {
            need(NAME_RE.test(String(pkg || '')), 'bad shot');
            closed();
            const jobs = path.join(studioRoot, 'jobs');
            const dir = path.join(jobs, String(pkg));
            const st = await fs.promises.lstat(dir).catch(() => null);
            need(st && st.isDirectory() && !st.isSymbolicLink(), 'no such shot');
            await shell.trashItem(dir);
            for (const zip of zipsOf(jobs, String(pkg))) await shell.trashItem(path.join(jobs, zip)).catch(() => {});
            send('studio', { changed: true });
            return { ok: true };
        },
        /** Studio stopped responding (its heartbeat went quiet): Blender ended at once, after the person said so in the window */
        'studio.forceClose': async () => ({ ok: await studio.forceClose() }),
        'studio.selftest': () => studio.studioPy('selftest'),
        /** A signed Studio update (studio-update-x.y.z.zip from the coordinator): Studio checks its signature and installs it */
        'studio.update': async () => {
            closed();
            const r = await dialog.showOpenDialog(ctx.win, { title: T().chooseStudioUpdate, properties: ['openFile'], filters: [{ name: T().zip, extensions: ['zip'] }] });
            const file = r.canceled ? '' : r.filePaths[0] || '';
            if (!file) return { cancelled: true };
            if (!/^studio-update-\d+\.\d+\.\d+\.zip$/i.test(path.basename(file))) throw said(400, 'not-an-update', '这不是 Studio 更新包（studio-update-x.y.z.zip）。', 'This is not a Studio update (studio-update-x.y.z.zip).');
            const to = path.join(studioRoot, path.basename(file));
            if (path.resolve(file).toLowerCase() !== path.resolve(to).toLowerCase()) await fs.promises.copyFile(file, to);
            const out = await studio.studioPy('update');
            send('studio', { changed: true });
            return out;
        },
        'studio.goBack': async () => { closed(); return studio.studioPy('go-back'); },
        'studio.guide': async () => {
            const p = studio.guide(lang());
            need(p, 'no guide');
            return opened(shell.openPath, p);
        },
        'studio.folder': async (which) => {
            const dir = path.join(studioRoot, ['jobs', 'finished', 'help'].includes(which) ? which : '');
            await fs.promises.mkdir(dir, { recursive: true });
            return opened(shell.openPath, dir);
        },
        'studio.now': () => nowState(),
        /**
         * A task's latest Blender work into Studio for any signed-in role: { org?, taskId, url?, mode?: 'review' | 'fix' }.
         * review: a read-only copy, opened read-only; fix: a working shot linked to the task, opened editable (backend/studio/review.js).
         * org: the task's work group; left out by an admin or project reviewer who has none
         */
        'studio.review': async (o) => {
            need(o && typeof o === 'object', 'bad request');
            const out = await review.run({ org: o.org, taskId: o.taskId, url: o.url, mode: o.mode, code: o.code });
            lookAtStudio();
            send('studio', { changed: true });
            return out;
        },

        /**
         * After sign-in: offline shots (no task yet) whose names match this person's tasks, to link ({ link: [{ package, taskId,
         * code, state }] }), and linked shots passed but not uploaded the app has not asked about yet ({ ask: [{ package,
         * taskId, code, zip }] }). Nothing is uploaded by itself
         */
        'studio.matchTasks': async () => {
            const group = org();
            const rows = [];
            for (const tab of ['', '/fix']) {
                try { rows.push(...((await api.page(`/${encodeURIComponent(group)}/work${tab}`)).props?.rows || [])); } catch (_) { /* that tab */ }
            }
            const byPkg = new Map(rows.filter((r) => r && typeof r.pkg === 'string').map((r) => [r.pkg, r]));
            const byId = new Map(rows.filter((r) => r && r.id).map((r) => [String(r.id), r]));
            // (a mark is only taken off a ZIP that was read)
            const shots = (rows.some((r) => r && r.refused) ? await studio.listVerified() : studio.list()).shots;
            // a ZIP the site's checks refused after it was marked as handed in (the app was closed then): the mark goes
            for (const x of shots) {
                const row = x.site && (!x.site.org || x.site.org === group) ? byId.get(x.site.taskId) : null;
                if (row && row.refused && x.handedIn && await refusedSince(x, row)) Object.assign(x, { handedIn: null, refused: true });
            }
            const asked = settings.get('askedUpload', {});
            return {
                link: shots.filter((x) => !x.site && byPkg.has(x.package)).map((x) => { const r = byPkg.get(x.package); return { package: x.package, taskId: String(r.id), code: String(r.code || ''), state: String(r.state || '') }; }),
                // only tasks still to do or returned (never one waiting for review or done), and for a returned one only its repair
                ask: shots.filter((x) => x.site && (!x.site.org || x.site.org === group) && x.zip && !x.handedIn && !x.refused && asked[x.package] !== x.zip.name
                    && byId.has(x.site.taskId) && (byId.get(x.site.taskId).state !== 'fix' || x.fix))
                    .map((x) => ({ package: x.package, taskId: x.site.taskId, code: x.site.code, zip: x.zip.name }))
            };
        },
        /** Link an offline shot to a task (its work/site.json), so it uploads to that task */
        'studio.link': async (pkg, taskId, code) => {
            need(NAME_RE.test(String(pkg || '')) && validId(String(taskId || '')));
            const shot = studio.list().shots.find((x) => x.package === pkg);
            need(shot && !shot.site, 'not an offline shot');
            studio.setSite(String(pkg), { taskId: String(taskId), org: org(), code: str(code, 100), downloadedAt: '', linkedAt: new Date().toISOString() });
            send('studio', { changed: true });
            return true;
        },
        /** The tasker answered "upload this shot?" (yes or no): not asked again for this ZIP */
        'studio.askedUpload': async (pkg) => {
            need(NAME_RE.test(String(pkg || '')));
            const shot = studio.list().shots.find((x) => x.package === pkg);
            const asked = settings.get('askedUpload', {});
            asked[pkg] = shot && shot.zip ? shot.zip.name : '';
            const keys = Object.keys(asked);
            for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete asked[k];
            settings.set('askedUpload', asked);
            return true;
        },
        /** A newer Studio on the site? { current, latest: { version, size } | null, available } (signed in only) */
        'studio.updateCheck': async () => {
            need(api.signedIn(), 'sign in first');
            return checkStudioUpdate(api, studio);
        },
        /**
         * Download the newer Studio from the site and install it (studio/siteupdate.js). Studio must be closed
         */
        'studio.updateFromSite': async () => {
            need(api.signedIn(), 'sign in first');
            closed();
            const out = await updateStudioFromSite({ api, studio, studioRoot, transferStart, need });
            if (out.updated) send('studio', { changed: true });
            return out;
        },
    };
};
