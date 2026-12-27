// @ts-check
'use strict';

// Why the site could not be reached, from the error the network gave: a word for the app ('clock' | 'certificate' |
// 'proxy-login' | 'proxy' | 'slow' | 'offline') and, where the person can do something about it, the words that say what.
// The error may be Node's (its codes, the real one in .cause) or Electron's (net::ERR_…, the updater's download).

/** The first that matches says it: a certificate that is not valid yet is a wrong clock, not a stranger's certificate */
const SIGNS = [
    ['clock', /^(?:CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|ERR_CERT_DATE_INVALID)$/],
    ['certificate', /^(?:SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT|UNABLE_TO_\w+|CERT_\w+|INVALID_CA|INVALID_PURPOSE|HOSTNAME_MISMATCH|ERR_TLS_CERT\w+|ERR_CERT_\w+|ERR_SSL_\w+|EPROTO)$/],
    ['proxy-login', /^(?:PROXY_LOGIN|ERR_PROXY_AUTH\w+|ERR_UNEXPECTED_PROXY_AUTH)$/],
    ['proxy', /^(?:PROXY_\w+|ERR_PROXY_\w+|ERR_TUNNEL_\w+|ERR_SOCKS_\w+|ERR_MANDATORY_PROXY\w+|ERR_NO_SUPPORTED_PROXIES)$/],
    ['slow', /^(?:TimeoutError|ETIMEDOUT|UND_ERR_\w*TIMEOUT|ERR_TIMED_OUT|ERR_CONNECTION_TIMED_OUT)$/]
];

/** Every code and name in an error and the ones behind it (.cause, and .errors of several tries) */
function codesOf(err, most = 20) {
    const codes = [];
    const queue = [err];
    for (let i = 0; i < queue.length && i < most; i++) {
        const e = queue[i];
        if (!e || typeof e !== 'object') continue;
        if (typeof e.code === 'string') codes.push(e.code);
        const chrome = /\bnet::(ERR_[A-Z_]+)/.exec(String(e.message || ''));
        if (chrome) codes.push(chrome[1]);
        if (typeof e.name === 'string') codes.push(e.name);
        if (e.cause) queue.push(e.cause);
        if (Array.isArray(e.errors)) queue.push(...e.errors);
    }
    return codes;
}

/** @param {any} err @returns {'clock' | 'certificate' | 'proxy-login' | 'proxy' | 'slow' | 'offline'} */
function whyOf(err) {
    const codes = codesOf(err);
    for (const [why, sign] of SIGNS) if (codes.some((c) => /** @type {RegExp} */ (sign).test(c))) return /** @type {any} */ (why);
    return 'offline';
}

/** The first code that says something, for the log ('' when there is none) */
const codeOf = (err) => codesOf(err).find((c) => /^[A-Z][A-Z0-9_]{2,}$/.test(c)) || '';

/** Only the reasons a person can act on; a plain "no connection" keeps the window's own words */
const WORDS = {
    clock: [
        '这台电脑的日期或时间可能不对，所以连不上网站。请在 Windows“设置 → 时间和语言”里打开“自动设置时间”，再试一次。',
        'The date or time on this PC may be wrong, so the site cannot be reached. In Windows Settings → Time & language, turn on “Set time automatically”, then try again.'
    ],
    certificate: [
        '不能和网站建立安全连接，可能被杀毒软件或公司网络拦住了。请换一个网络再试，或请管理这台电脑的人帮忙。',
        'No safe connection to the site: an antivirus program or a company network may be in between. Try another network, or ask the person who looks after this PC.'
    ],
    'proxy-login': [
        '这个网络的代理要求用户名和密码，Ybtianke 不能代你输入。请换一个网络，或请管理网络的人允许 Ybtianke 连接。',
        'The proxy of this network asks for a name and password, and Ybtianke cannot give them. Use another network, or ask the person who looks after the network to let Ybtianke through.'
    ],
    proxy: [
        'Windows 设置了代理，但通过它连不上网站。请检查网络和代理软件，或在 Windows“设置 → 网络和 Internet → 代理”里关掉代理，再试一次。',
        'Windows is set to use a proxy, and the site cannot be reached through it. Check the network and your proxy program, or turn the proxy off in Windows Settings → Network & internet → Proxy, then try again.'
    ]
};
/** { zh, en } for a reason, null when the window's own words are as good */
const wordsFor = (why) => (WORDS[why] ? { zh: WORDS[why][0], en: WORDS[why][1] } : null);

module.exports = { whyOf, codeOf, wordsFor };
