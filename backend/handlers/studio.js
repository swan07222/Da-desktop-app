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

/** A drive: E: or E:\ */
const DRIVE_RE = /^[A-Z]:\\?$/i;

module.exports = (ctx) => {
    const { api, settings, studio, studioRoot, review, send, T, lang, markOutdated, openShot, lookAtStudio, nowState, org, need, str, said } = ctx;
    const closed = () => { if (studio.running()) throw said(409, 'studio-open', '请先关闭 Ybtianke Studio，再试一次。', 'Close Ybtianke Studio first, then try again.'); };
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
            // (an update and "Quit" wait for the copy)
            return ctx.during('transfer', async () => {
                // after the choice: the first set-up takes many seconds, and a button that shows nothing looks broken
                await studio.setup().catch(() => {});
                return studio.add(r.filePaths);
            });
        },
        /**
         * The Blender file a shot is begun from (a website task brings its video only): picked here, a copy goes beside the video →
         * { package }, or null when nothing was picked
         */
        'studio.addBlend': async (pkg) => {
            need(NAME_RE.test(String(pkg || '')), 'bad shot');
            const r = await dialog.showOpenDialog(ctx.win, { title: T().chooseBlend, properties: ['openFile'], filters: [{ name: 'Blender', extensions: ['blend'] }] });
            if (r.canceled || !r.filePaths.length) return null;
            await ctx.during('transfer', () => studio.addBlend(String(pkg), r.filePaths[0]));
            return { package: String(pkg) };
        },
        /** Open Studio, on this shot ('' for the shot list, 'practice' for the practice shot); { problem: true }: on the shot's first problem */
        'studio.open': async (pkg, o) => openShot(str(pkg, 120), { switch: Boolean(o && o.switch), problem: Boolean(o && o.problem) }),
        /** The USB sticks plugged in now: [{ root: 'E:\\', name: 'E: KINGSTON' }] (a Studio before 0.8.4 answers the letters only) */
        'studio.drives': async () => ((await studio.helper('drives')).drives || [])
            .map((d) => (d && typeof d === 'object' ? { root: String(d.root || ''), name: String(d.name || d.root || '') } : { root: String(d), name: String(d).slice(0, 2) }))
            .filter((d) => DRIVE_RE.test(d.root)),
        /** Copy the passed ZIPs of these shots onto a USB stick, Studio's way: { ok, done: [{ package, what }], left: [package], folder } */
        'studio.handIn': async (drive, pkgs) => {
            need(DRIVE_RE.test(String(drive || '')) && Array.isArray(pkgs) && pkgs.length && pkgs.length <= 500 && pkgs.every((p) => NAME_RE.test(String(p))));
            // an update and "Quit" wait for the copy, however long the stick takes
            return ctx.during('transfer', async () => {
                // Studio notes the stick over the website's mark: that the website has the ZIP is kept by the app
                for (const x of (await studio.listVerified()).shots) if (pkgs.includes(x.package) && x.site && x.zip && x.handedIn) studio.noteSent(x.package, x.zip.sha256);
                const out = await studio.helper('hand-in', String(drive).slice(0, 2), ...pkgs.map(String));
                send('studio', { changed: true });
                return out;
            });
        },
        /**
         * Remove a shot from the list: its folder in jobs/ (and its ZIPs there, a repair's too) goes to the Recycle Bin, so it can be
         * restored; never while Studio is open. Its handed-in ZIP in finished/ stays.
         */
        /** A shot off this PC, or a ZIP in jobs/ that Studio cannot use: into the Recycle Bin */
        'studio.remove': async (pkg) => {
            const jobs = path.join(studioRoot, 'jobs');
            if (/\.zip$/i.test(String(pkg || ''))) {
                need(studio.list().zips.includes(pkg), 'no such zip');
                closed();
                await shell.trashItem(path.join(jobs, pkg));
                send('studio', { changed: true });
                return { ok: true };
            }
            need(NAME_RE.test(String(pkg || '')), 'bad shot');
            closed();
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
        /** A signed Studio update (studio-update-x.y.z.zip from an admin): Studio checks its signature and installs it */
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
         * After sign-in: offline shots (no task yet) whose names match tasks this person has taken, to link ({ link: [{ package, taskId,
         * code, state }] }), and linked shots passed but not uploaded the app has not asked about yet ({ ask: [{ package,
         * taskId, code, zip }] }). Nothing is uploaded by itself
         */
        'studio.matchTasks': async () => {
            const group = org();
            const rows = [];
            for (const tab of ['', '/fix']) {
                try { rows.push(...((await api.page(`/${encodeURIComponent(group)}/work${tab}`)).props?.rows || [])); } catch (_) { /* that tab */ }
            }
            // only the tasks this person holds: a free one, or someone else's of the same name, is not theirs to link or upload
            const mine = rows.filter((r) => r && r.id && (r.claim === undefined || r.claim === 'mine'));
            const byPkg = new Map(mine.filter((r) => typeof r.pkg === 'string').map((r) => [r.pkg, r]));
            const byId = new Map(mine.map((r) => [String(r.id), r]));
            // every finished ZIP read: a mark is only taken off, and an upload only offered, for the very ZIP
            const shots = (await studio.listVerified()).shots;
            // a ZIP the site's checks refused, or that was taken back from review, after it was marked as handed in: the mark goes
            for (const x of shots) {
                const row = x.site && (!x.site.org || x.site.org === group) ? byId.get(x.site.taskId) : null;
                const why = row ? await markOutdated(x, row) : '';
                if (why) Object.assign(x, { handedIn: null }, why === 'refused' ? { refused: true } : {});
            }
            const asked = settings.get('askedUpload', {});
            return {
                link: shots.filter((x) => !x.site && byPkg.has(x.package)).map((x) => { const r = byPkg.get(x.package); return { package: x.package, taskId: String(r.id), code: String(r.code || ''), state: String(r.state || '') }; }),
                // only tasks still to do or returned (never one waiting for review or done), and for a returned one only its repair, never
                // the ZIP that was returned
                ask: shots.filter((x) => {
                    const row = x.site && !x.site.desk && (!x.site.org || x.site.org === group) ? byId.get(x.site.taskId) : null;
                    return row && x.zip && x.zip.sha256 && !x.handedIn && !x.refused && asked[x.package] !== x.zip.sha256
                        && (row.state !== 'fix' || x.fix) && !(row.sub && row.sub.sha === x.zip.sha256);
                }).map((x) => ({ package: x.package, taskId: x.site.taskId, code: x.site.code, zip: x.zip.name }))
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
        /** The tasker answered "upload this shot?" (yes or no): not asked again for this ZIP (a newer one of the shot is asked about) */
        'studio.askedUpload': async (pkg) => {
            need(NAME_RE.test(String(pkg || '')));
            const shot = (await studio.listVerified()).shots.find((x) => x.package === pkg);
            const asked = settings.get('askedUpload', {});
            asked[pkg] = (shot && shot.zip && shot.zip.sha256) || '';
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
         * Get the newer Studio (studio/siteupdate.js): its own program is opened to update itself, or { page } to download it from
         */
        'studio.updateFromSite': async () => {
            need(api.signedIn(), 'sign in first');
            return updateStudioFromSite({ api, studio });
        },
    };
};
