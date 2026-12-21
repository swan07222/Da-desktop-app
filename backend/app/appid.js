// @ts-check
'use strict';

// Windows groups taskbar buttons, and the Start menu's app list merges shortcuts, by the AppUserModelID. The installed app
// uses the installer's (package.json build.appId; a constant, never read from package.json at run time: electron-builder
// strips its "build" section from the packaged copy; test/package-build.test.js keeps the two the same). A development run
// (electron.exe) uses its own: a shortcut it leaves (Start menu "Electron.lnk") must never carry the installed app's ID,
// or Windows lists the installed Ybtianke as "Electron".

const APP_USER_MODEL_ID = 'cn.model3d.desktop';
const DEV_APP_USER_MODEL_ID = 'cn.model3d.desktop.dev';

/** The ID of this run: the installed app's, or the development one's */
const appUserModelId = (packaged) => (packaged ? APP_USER_MODEL_ID : DEV_APP_USER_MODEL_ID);

module.exports = { APP_USER_MODEL_ID, DEV_APP_USER_MODEL_ID, appUserModelId };
