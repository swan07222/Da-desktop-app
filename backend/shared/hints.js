'use strict';

// What to do next, for every error the window shows: { zh, en } by the error's code, else by its status. The window puts it
// under the error itself (a transfer that failed, a refused call), so a person never sees only "error".

const BY_CODE = {
    'offline-mode': ['登录后才能使用这个功能。离线时仍可在 Studio 里工作。', 'Sign in to use this. You can still work in Studio while offline.'],
    network: ['检查网络后点“重试”。Studio 里的工作不受影响。', 'Check the network, then press Retry. Your work in Studio is safe.'],
    timeout: ['网络太慢。稍后再试，下载会从断开的地方继续。', 'The network is too slow. Try again later; downloads continue where they stopped.'],
    'password-needed': ['请先在浏览器里为账号设置密码，然后回来重试。', 'Set a password for your account in the browser first, then try again.'],
    'two-factor-needed': ['管理员账号需要先开启两步验证（在浏览器里打开账号页）。', 'Admin accounts need two-step sign-in first (open your account page in the browser).'],
    'no-studio': ['Studio 有自己的安装程序：请从网站下载并安装，然后再试。', 'Studio has its own installer: download it from the website, install it, then try again.'],
    'studio-open': ['先关闭 Ybtianke Studio，再试一次。', 'Close Ybtianke Studio first, then try again.'],
    'no-zip': ['在 Studio 里检查这个镜头，通过后再上传。', 'Check this shot in Studio; upload it once the check passes.'],
    'not-checked': ['在 Studio 里检查这个镜头，或确认要上传未检查的文件。', 'Check this shot in Studio, or confirm you want to upload it unchecked.'],
    'not-yours': ['这个任务已经不归你了。你的工作保留在 Studio 里；请联系组长。', 'This task is no longer yours. Your work stays in Studio; ask your team leader.'],
    'no-upload': ['还没有可以打开的上传。等任务上传后再试。', 'Nothing has been uploaded to open yet. Try again after an upload.'],
    'no-blend': ['上传里没有 Blender 文件。请让上传的人重新上传完整的包。', 'The upload has no Blender file. Ask the uploader for a complete pack.'],
    'not-a-shot': ['这个文件不是一个镜头包。请联系分发人员。', 'This file is not a shot pack. Contact your coordinator.'],
    'bad-checksum': ['文件下载不完整，已删除。请再下载一次。', 'The file did not arrive whole and was removed. Download it again.'],
    'disk-full': ['磁盘空间不够。清理一些文件后再试。', 'The disk is full. Free some space, then try again.'],
    'file-too-large': ['请压缩，或分成几个小文件再发。', 'Compress it, or split it into smaller files, then send it.'],
    moved: ['网站把这个下载转到了别处。请在浏览器里打开网站试试。', 'The site sent this download elsewhere. Try it on the website in the browser.'],
    'no-site': ['在“设置”里填写网站地址。', 'Enter the site address in Settings.'],
    'switch-shot': ['Blender 正在打开另一个镜头。先保存，再确认切换。', 'Blender has another shot open. Save it, then confirm the switch.'],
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
const SERVER = ['网站暂时出了问题。稍后再试，你的工作不会丢。', 'The site has a problem right now. Try again later; your work is safe.'];

/** { zh, en }: what to do after this error */
function hintOf(err) {
    const code = err && err.code;
    if (code && err.message && /ENOSPC/.test(String(err.message))) return words(BY_CODE['disk-full']);
    if (code === 'ENOSPC') return words(BY_CODE['disk-full']);
    if (code && BY_CODE[code]) return words(BY_CODE[code]);
    const status = Number(err && err.status);
    // the site says how large a file may be (chat: it depends on the account)
    const max = status === 413 ? Math.floor(Number(err.data && err.data.max) / 1048576) : 0;
    if (max > 0) return words([`文件太大，最大 ${max} MB。`, `The file is too large: the limit is ${max} MB.`]);
    if (Number.isFinite(status) && BY_STATUS[status]) return words(BY_STATUS[status]);
    if (status >= 500) return words(SERVER);
    return words(['再试一次；还不行请联系组长。', 'Try again; if it still fails, ask your team leader.']);
}
const words = (pair) => ({ zh: pair[0], en: pair[1] });

module.exports = { hintOf };
