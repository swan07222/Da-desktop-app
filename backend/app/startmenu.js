// @ts-check
'use strict';

// The Start menu entry. Windows shows notifications only for an app with a Start menu shortcut carrying its ID; when there is
// none, Electron makes one itself, with no proper icon. So the installed app keeps its own: Programs\Ybtianke.lnk with its ID
// (the installer's name), and drops a "Model3D.lnk" (the app's name up to 1.1.4) that points at this program or at the old one.
// Installed app on Windows only; a development run (electron.exe) is left alone.

const fs = require('fs');
const path = require('path');

const NAME = 'Ybtianke';
const OLD = ['Model3D'];

/** shell: Electron's shell; appData: app.getPath('appData'); exe: process.execPath; id: the AppUserModelID */
function keepStartMenuEntry({ shell, appData, exe, id, log }) {
    const dir = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    const same = (a, b) => path.resolve(a || '').toLowerCase() === path.resolve(b || '').toLowerCase();
    try {
        const link = path.join(dir, `${NAME}.lnk`);
        let ok = false;
        if (fs.existsSync(link)) {
            try { const l = shell.readShortcutLink(link); ok = same(l.target, exe) && l.appUserModelId === id; } catch (_) { ok = false; }
        }
        if (!ok) {
            fs.mkdirSync(dir, { recursive: true });
            shell.writeShortcutLink(link, fs.existsSync(link) ? 'replace' : 'create', {
                target: exe, cwd: path.dirname(exe), icon: exe, iconIndex: 0, appUserModelId: id, description: NAME
            });
        }
        for (const name of OLD) {
            const old = path.join(dir, `${name}.lnk`);
            if (!fs.existsSync(old)) continue;
            let target = '';
            try { target = shell.readShortcutLink(old).target; } catch (_) { continue; }
            if (same(target, exe) || /[\\/]Model3D\.exe$/i.test(target || '')) fs.rmSync(old, { force: true });
        }
        return true;
    } catch (err) {
        if (log) log('startmenu', err);
        return false;
    }
}

module.exports = { keepStartMenuEntry, NAME };
