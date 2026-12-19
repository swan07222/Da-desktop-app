// @ts-check
'use strict';

// Sharing the screen in a call: the person picks which screen or window (Electron has no picker of its own). A list in a
// message box, screens first; Cancel shares nothing. electron ({ desktopCapturer, dialog }) is passed in, for tests.

const MOST = 12; // a message box holds a dozen buttons at most

/** The sources offered: whole screens first, then windows with a title (not this app's own), at most MOST */
function shareChoices(sources) {
    const list = Array.isArray(sources) ? sources : [];
    const screens = list.filter((s) => String(s.id || '').startsWith('screen:'));
    const windows = list.filter((s) => String(s.id || '').startsWith('window:') && String(s.name || '').trim() && !/^Ybtianke$/i.test(String(s.name).trim()));
    return [...screens, ...windows].slice(0, MOST);
}

function label(s, i, screens, en) {
    if (String(s.id).startsWith('screen:')) return screens > 1 ? (en ? `Screen ${i + 1}` : `屏幕 ${i + 1}`) : (en ? 'Whole screen' : '整个屏幕');
    const name = String(s.name).trim();
    return name.length > 40 ? `${name.slice(0, 39)}…` : name;
}

/** The source picked, or null (cancelled, nothing to share) */
async function pickShare({ desktopCapturer, dialog }, win, lang = 'zh') {
    const en = lang === 'en';
    const choices = shareChoices(await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } }));
    if (!choices.length) return null;
    const screens = choices.filter((s) => String(s.id).startsWith('screen:')).length;
    const buttons = [...choices.map((s, i) => label(s, i, screens, en)), en ? 'Cancel' : '取消'];
    const { response } = await dialog.showMessageBox(win, {
        type: 'question', title: 'Ybtianke', buttons, cancelId: buttons.length - 1, defaultId: 0, noLink: true,
        message: en ? 'What do you want to share?' : '要共享什么？',
        detail: en ? 'Everyone in the call sees it until you stop sharing.' : '在你停止共享之前，通话中的每个人都能看到它。'
    });
    return response >= 0 && response < choices.length ? choices[response] : null;
}

module.exports = { pickShare, shareChoices };
