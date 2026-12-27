'use strict';

// What a person reads when something failed: { zh, en }, what went wrong and what to do, by the error's code, else by its status. Each
// is complete by itself. An error that says it already gets none of these: one with words of its own (zh and en: said(), StudioError),
// and a refusal of the site's with its reason

const BY_CODE = {
    'offline-mode': ['登录后才能使用这个功能。离线时仍可在 Studio 里工作。', 'Sign in to use this. You can still work in Studio while offline.'],
    network: ['连不上网站。请检查网络，再试一次。Studio 里的工作不受影响。', 'The site cannot be reached. Check the network, then try again. Your work in Studio is safe.'],
    timeout: ['网络太慢。稍后再试，下载会从断开的地方继续。', 'The network is too slow. Try again later; downloads continue where they stopped.'],
    'password-needed': ['请先为账号设置密码，然后再试一次。', 'Choose a password for your account first, then try again.'],
    'two-factor-needed': ['管理员账号需要先开启两步验证（在浏览器里打开账号页）。', 'Admin accounts need two-step sign-in first (open your account page in the browser).'],
    'no-studio': ['没有安装 Ybtianke Studio。它有自己的安装程序：请从网站下载并安装，然后再试。', 'Ybtianke Studio is not installed. It has its own installer: download it from the website, install it, then try again.'],
    'studio-open': ['请先关闭 Ybtianke Studio，再试一次。', 'Close Ybtianke Studio first, then try again.'],
    'not-a-shot': ['这个文件不是一个镜头包。请联系分发人员。', 'This file is not a shot pack. Contact your coordinator.'],
    'bad-checksum': ['文件下载不完整，已删除。请再下载一次。', 'The file did not arrive whole and was removed. Download it again.'],
    'disk-full': ['磁盘空间不够。清理一些文件后再试。', 'The disk is full. Free some space, then try again.'],
    'file-write': ['文件没能保存：它的文件夹不能写入，或有别的程序正在使用这个文件。请关闭那个程序，再试一次。下载文件夹可以在“设置 → 高级”里更改。',
        'The file could not be saved: its folder cannot be written to, or another program is using the file. Close that program, then try again. The download folder can be changed in Settings → Advanced.'],
    'in-use': ['这台电脑上的一个文件正被别的程序使用，或不允许更改。请关闭用到它的程序和文件夹，再试一次。',
        'A file on this PC is in use by another program, or may not be changed. Close the programs and folders that use it, then try again.'],
    'file-changed': ['这个 ZIP 刚刚被改动过。请在 Studio 里再检查一次这个镜头，然后重新上传。', 'The ZIP was changed just now. Check the shot again in Studio, then upload it again.'],
    'not-zip': ['这不是 ZIP 文件。请选择这个镜头的 ZIP。', 'This is not a ZIP file. Choose the ZIP of this shot.'],
    moved: ['网站把这个下载转到了别处。请在浏览器里打开网站试试。', 'The site sent this download elsewhere. Try it on the website in the browser.'],
    'no-site': ['请先在“设置”里填写网站地址。', 'Enter the site address in Settings first.'],
    'not-model3d': ['这个地址没有找到 Ybtianke 网站。请检查地址和网络，再试一次。', 'No Ybtianke site was found at this address. Check the address and the network, then try again.'],
    'rate-limited': ['操作太频繁，请稍等一会儿再试。', 'Too many tries. Wait a moment, then try again.']
};
const BY_STATUS = {
    400: ['请求有误。刷新后再试；还不行请联系组长。', 'Something in the request was wrong. Refresh and try again; if it persists, ask your team leader.'],
    401: ['登录已过期，请重新登录。', 'Your sign-in has expired. Sign in again.'],
    403: ['你的账号没有这个权限。需要时请联系组长或管理员。', 'Your account may not do this. Ask your team leader or an admin if you need it.'],
    404: ['找不到了：可能已被移走或删除。刷新列表看看。', 'It is no longer there: it may have been moved or removed. Refresh the list.'],
    409: ['状态已经变了（比如别人已领取）。刷新后再看。', 'Things changed meanwhile (someone may have taken it). Refresh and look again.'],
    410: ['这个已经不存在了。刷新列表。', 'This no longer exists. Refresh the list.'],
    413: ['文件太大。请联系分发人员。', 'The file is too large. Contact your coordinator.'],
    429: BY_CODE['rate-limited'],
    0: BY_CODE.network
};
/**
 * Refusals whose own sentence says why ("A reviewer (Li) has opened T011, so its review can’t be cancelled; ask them in chat"): nothing
 * is put under it. Not 401 and 404: there the words above say what to do
 */
const saysWhy = (status) => status >= 400 && status < 500 && status !== 401 && status !== 404;
/**
 * A sentence for a person: Chinese, or English of three words and more (most of the site's end without a full stop); not a code, a
 * status line, a page or a developer's note. The window has the same rule (frontend/src/shared/lib/errorText.ts)
 */
const isSentence = (x) => {
    const s = typeof x === 'string' ? x.trim() : '';
    if (!s || s.length > 300 || /[<>{}]|https?:|^HTTP \d|\n\s*at /.test(s)) return false;
    return /[\u4e00-\u9fff]/.test(s) || (/^[A-Z][^\s_]*(?:\s+\S+){2,}$/.test(s) && /[a-z]/.test(s));
};
const SERVER = ['网站暂时出了问题。稍后再试，你的工作不会丢。', 'The site has a problem right now. Try again later; your work is safe.'];

/** What Windows says of a file it would not give */
const HELD = ['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY', 'EROFS'];
const NONE = ['', ''];

/** { zh, en }: this app's words for an error, both '' when it says it itself */
function hintOf(err) {
    if (err && err.zh && err.en) return words(NONE);
    const code = err && err.code;
    if (code && /ENOSPC/.test(`${code} ${err.message}`)) return words(BY_CODE['disk-full']);
    if (HELD.includes(code)) return words(BY_CODE['in-use']);
    if (code === 'network' && (err.why === 'slow' || err.message === 'timeout')) return words(BY_CODE.timeout);
    if (code && Object.hasOwn(BY_CODE, code)) return words(BY_CODE[code]);
    const status = Number(err && err.status);
    // the site says how large a file may be (chat: it depends on the account)
    const max = status === 413 ? Math.floor(Number(err.data && err.data.max) / 1048576) : 0;
    if (max > 0) return words([`文件太大，最大 ${max} MB。`, `The file is too large: the limit is ${max} MB.`]);
    if (saysWhy(status) && isSentence(err.message)) return words(NONE);
    if (Number.isFinite(status) && BY_STATUS[status]) return words(BY_STATUS[status]);
    if (status >= 500) return words(SERVER);
    return words(['没有成功。请再试一次；还不行请联系组长。', 'That did not work. Try again; if it still fails, ask your team leader.']);
}
const words = (pair) => ({ zh: pair[0], en: pair[1] });
/** The words for a code, for an error made with it */
const byCode = (code) => words(BY_CODE[code]);

module.exports = { hintOf, byCode, isSentence };
