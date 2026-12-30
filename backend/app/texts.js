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
        updateWaits: { studio: '更新：等 Studio 关闭', call: '更新：等通话结束', transfer: '更新：等文件传完', sending: '更新：等消息发出' },
        updateMissed: '更新没有装上', updateMissedBody: (v) => `仍在使用原来的版本。请打开 Ybtianke，重新安装 ${v}。`,
        updateRequired: '需要更新', updateRequiredBody: (v) => `此版本已不再受支持，正在安装 Ybtianke ${v}。`,
        downloaded: '下载完成', downloadFailed: '下载失败', uploaded: '上传完成', uploadFailed: '上传失败',
        stillRunning: 'Ybtianke 仍在后台运行', stillRunningBody: '新消息会在这里提醒您。右键托盘图标可退出。',
        newNotice: '新通知', newMessage: '新消息', newInChats: (n) => `${n} 个聊天有新消息`, comma: '、', voice: '语音消息', shot: '镜头', answer: '接听', decline: '拒绝', file: '文件', chooseFolder: '选择保存位置', chooseZip: '选择做好的 ZIP 交付包',
        chooseFile: '选择文件', zip: 'ZIP 文件', allFiles: '所有文件',
        chooseShots: '选择镜头文件夹', chooseBlend: '选择这个镜头的起始 Blender 文件', chooseShotZips: '选择镜头 ZIP', chooseStudioUpdate: '选择 Studio 更新包 (studio-update-x.y.z.zip)',
        studioSetup: '正在安装 Ybtianke Studio…', studioSetupFailed: 'Ybtianke Studio 安装失败', toStudio: '已下载到 Studio', toStudioFailed: '下载到 Studio 失败',
        offlineTasker: '离线模式', online: '在线', offline: '网站连不上', transfers: (n) => `${n} 个传输中`, studioOpen: 'Studio 已打开',
        restart: '重新启动', windowFails: 'Ybtianke 的窗口一再出错。', windowFailsBody: '重新启动通常可以解决。Studio 里的工作不受影响。', openAgain: '再打开窗口',
        wait: '继续等待', windowHangs: 'Ybtianke 的窗口没有反应。', windowHangsBody: '可以再等一会儿，或重新载入窗口。Studio 和正在传输的文件不受影响，正在进行的通话会断开。', loadAgain: '重新载入',
        quitAnyway: '仍然退出', keepRunning: '继续在后台运行', quitWhileSending: '还有消息或文件正在发送。现在退出，没发出去的文字会留在聊天里，文件需要重新发送。', quitWhileCopying: '镜头还在复制。现在退出，没复制完的镜头需要重新复制。', quitWhileMoving: (n) => `还有 ${n} 个下载或上传没有完成。现在退出，下次登录时下载会接着进行，上传需要重新开始。`
    },
    en: {
        open: 'Open Ybtianke', checkUpdates: 'Check for updates', startAtLogin: 'Start with Windows', quit: 'Quit',
        unread: (n) => `${n} unread message${n === 1 ? '' : 's'}`, restartUpdate: 'Restart to update',
        updateReady: 'Update downloaded', updateReadyBody: (v) => `Ybtianke ${v} installs when you quit the app, or while its window is hidden and nothing is running.`,
        updateReadyAskBody: (v) => `Ybtianke ${v} is ready. To install it, press Restart in Settings.`,
        updateWaits: { studio: 'Update: waits for Studio', call: 'Update: waits for the call', transfer: 'Update: waits for transfers', sending: 'Update: waits for a message' },
        updateMissed: 'The update was not installed', updateMissedBody: (v) => `You are still on the version before. Open Ybtianke to install ${v} again.`,
        updateRequired: 'Update required', updateRequiredBody: (v) => `This version is no longer supported. Installing Ybtianke ${v}.`,
        downloaded: 'Download complete', downloadFailed: 'Download failed', uploaded: 'Upload complete', uploadFailed: 'Upload failed',
        stillRunning: 'Ybtianke is still running', stillRunningBody: 'New messages show here. Right-click the tray icon to quit.',
        newNotice: 'New notice', newMessage: 'New message', newInChats: (n) => `New messages in ${n} chats`, comma: ', ', voice: 'Voice message', shot: 'Shot', answer: 'Answer', decline: 'Decline', file: 'File', chooseFolder: 'Choose where to save', chooseZip: 'Choose the finished ZIP pack',
        chooseFile: 'Choose a file', zip: 'ZIP files', allFiles: 'All files',
        chooseShots: 'Choose shot folders', chooseBlend: 'Choose the Blender file this shot starts from', chooseShotZips: 'Choose shot ZIPs', chooseStudioUpdate: 'Choose the Studio update (studio-update-x.y.z.zip)',
        studioSetup: 'Setting up Ybtianke Studio…', studioSetupFailed: 'Ybtianke Studio could not be set up', toStudio: 'Downloaded to Studio', toStudioFailed: 'Download to Studio failed',
        offlineTasker: 'Offline mode', online: 'Online', offline: 'Site unreachable', transfers: (n) => `${n} transfer${n === 1 ? '' : 's'} running`, studioOpen: 'Studio open',
        restart: 'Restart', windowFails: 'The Ybtianke window keeps failing.', windowFailsBody: 'A restart usually helps. Your work in Studio is not affected.', openAgain: 'Open the window again',
        wait: 'Wait', windowHangs: 'The Ybtianke window is not answering.', windowHangsBody: 'Wait a little, or load the window again. Studio and file transfers go on; a call would end.', loadAgain: 'Load again',
        quitAnyway: 'Quit anyway', keepRunning: 'Keep running', quitWhileSending: 'A message or file is still being sent. If you quit now, the unsent words stay in the chat; a file has to be sent again.', quitWhileCopying: 'Shots are still being copied. If you quit now, the ones not finished have to be copied again.', quitWhileMoving: (n) => `${n} download${n === 1 ? '' : 's'} or upload${n === 1 ? '' : 's'} not finished. If you quit now, downloads carry on at the next sign-in; uploads start again.`
    }
};
module.exports = (lang) => (lang === 'en' ? TEXTS.en : TEXTS.zh);
