// @ts-check
'use strict';

// The main process's own words (tray menu, notifications, dialogs), in the language chosen in Settings (default Chinese).
// The window's words are in frontend/src/shared/i18n/.
const TEXTS = {
    zh: {
        open: '打开 Ybtianke', checkUpdates: '检查更新', startAtLogin: '开机启动', quit: '退出',
        unread: (n) => `${n} 条未读消息`, restartUpdate: '重启以安装更新',
        updateReady: '新版本已下载', updateReadyBody: (v) => `Ybtianke ${v} 将在退出应用时，或窗口隐藏后空闲时安装。`,
        updateReadyAskBody: (v) => `Ybtianke ${v} 已下载。要安装它，请在“设置”里点“重启”。`,
        updateUnsafe: '更新没有通过安全检查，未安装。请稍后再试，或联系管理员。',
        updateRequired: '需要更新', updateRequiredBody: (v) => `此版本已不再受支持，正在安装 Ybtianke ${v}。`,
        downloaded: '下载完成', downloadFailed: '下载失败', uploaded: '上传完成', uploadFailed: '上传失败',
        stillRunning: 'Ybtianke 仍在后台运行', stillRunningBody: '新消息会在这里提醒您。右键托盘图标可退出。',
        newNotice: '新通知', newMessage: '新消息', file: '文件', chooseFolder: '选择保存位置', chooseZip: '选择做好的 ZIP 交付包',
        chooseFile: '选择文件', zip: 'ZIP 文件', allFiles: '所有文件',
        chooseShots: '选择镜头文件夹', chooseShotZips: '选择镜头 ZIP', chooseStudioUpdate: '选择 Studio 更新包 (studio-update-x.y.z.zip)',
        studioSetup: '正在安装 Ybtianke Studio…', studioSetupFailed: 'Ybtianke Studio 安装失败', toStudio: '已下载到 Studio', toStudioFailed: '下载到 Studio 失败',
        offlineTasker: '离线模式', online: '在线', offline: '网站连不上', transfers: (n) => `${n} 个传输中`, studioOpen: 'Studio 已打开',
        quitAnyway: '仍然退出', keepRunning: '继续在后台运行', quitWhileMoving: (n) => `还有 ${n} 个下载或上传没有完成。现在退出，下次登录时下载会接着进行，上传需要重新开始。`
    },
    en: {
        open: 'Open Ybtianke', checkUpdates: 'Check for updates', startAtLogin: 'Start with Windows', quit: 'Quit',
        unread: (n) => `${n} unread message${n === 1 ? '' : 's'}`, restartUpdate: 'Restart to update',
        updateReady: 'Update downloaded', updateReadyBody: (v) => `Ybtianke ${v} installs when you quit the app, or while its window is hidden and nothing is running.`,
        updateReadyAskBody: (v) => `Ybtianke ${v} is ready. To install it, press Restart in Settings.`,
        updateUnsafe: 'The update failed its safety check and was not installed. Try again later or tell an admin.',
        updateRequired: 'Update required', updateRequiredBody: (v) => `This version is no longer supported. Installing Ybtianke ${v}.`,
        downloaded: 'Download complete', downloadFailed: 'Download failed', uploaded: 'Upload complete', uploadFailed: 'Upload failed',
        stillRunning: 'Ybtianke is still running', stillRunningBody: 'New messages show here. Right-click the tray icon to quit.',
        newNotice: 'New notice', newMessage: 'New message', file: 'File', chooseFolder: 'Choose where to save', chooseZip: 'Choose the finished ZIP pack',
        chooseFile: 'Choose a file', zip: 'ZIP files', allFiles: 'All files',
        chooseShots: 'Choose shot folders', chooseShotZips: 'Choose shot ZIPs', chooseStudioUpdate: 'Choose the Studio update (studio-update-x.y.z.zip)',
        studioSetup: 'Setting up Ybtianke Studio…', studioSetupFailed: 'Ybtianke Studio could not be set up', toStudio: 'Downloaded to Studio', toStudioFailed: 'Download to Studio failed',
        offlineTasker: 'Offline mode', online: 'Online', offline: 'Site unreachable', transfers: (n) => `${n} transfer${n === 1 ? '' : 's'} running`, studioOpen: 'Studio open',
        quitAnyway: 'Quit anyway', keepRunning: 'Keep running', quitWhileMoving: (n) => `${n} download${n === 1 ? '' : 's'} or upload${n === 1 ? '' : 's'} not finished. If you quit now, downloads carry on at the next sign-in; uploads start again.`
    }
};
module.exports = (lang) => (lang === 'en' ? TEXTS.en : TEXTS.zh);
