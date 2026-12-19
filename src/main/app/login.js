// @ts-check
'use strict';

// Start with Windows. The app starts hidden in the tray then (--hidden). Windows tells login items apart by their arguments,
// so they are read with the same arguments they were written with: without them openAtLogin always reads false.
const { app } = require('electron');

const ARGS = ['--hidden'];

const startAtLogin = () => app.getLoginItemSettings({ args: ARGS }).openAtLogin;

function setStartAtLogin(on) {
    app.setLoginItemSettings({ openAtLogin: Boolean(on), args: ARGS });
    return startAtLogin();
}

module.exports = { startAtLogin, setStartAtLogin };
