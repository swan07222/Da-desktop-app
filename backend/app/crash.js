// @ts-check
'use strict';

const { app, dialog } = require('electron');

/** busy(): a call, a transfer or Studio is going on; quitting(): called just before the app restarts */
function watchCrashes({ log, reporter, lang, busy, quitting }) {
    // an error nothing caught: written to logs/main.log (scrubbed), and reported when reporting is on. One that was thrown
    // (not a rejected promise) may have left the app half broken: once nothing is busy the person is offered a restart
    let offeredRestart = false;
    const crashed = (kind) => (err) => {
        log.write(kind, err);
        reporter.report('main', err).catch(() => {});
        if (kind === 'uncaught' && !offeredRestart && app.isReady()) offerRestart();
    };
    function offerRestart() {
        offeredRestart = true;
        const ask = () => {
            if (busy()) { setTimeout(ask, 30_000).unref(); return; }
            const en = lang() === 'en';
            dialog.showMessageBox({
                type: 'warning', title: 'Ybtianke', buttons: en ? ['Restart', 'Later'] : ['重新启动', '稍后'], defaultId: 0, cancelId: 1,
                message: en ? 'Something went wrong inside Ybtianke.' : 'Ybtianke 内部出错了。',
                detail: en ? 'Restart it so it works properly again. Your work in Studio is not affected.' : '请重新启动，让它恢复正常。Studio 里的工作不受影响。'
            }).then(({ response }) => { if (response === 0) { quitting(); app.relaunch(); app.quit(); } }, () => {});
        };
        ask();
    }
    process.on('uncaughtException', crashed('uncaught'));
    process.on('unhandledRejection', crashed('unhandled-rejection'));
}

module.exports = { watchCrashes };
