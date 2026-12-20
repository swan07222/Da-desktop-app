// @ts-check
'use strict';

// The parts of scripts/build.js that decide something, kept apart so tests can check them without building.

const fs = require('fs');
const path = require('path');

/** The certificate electron-builder will sign with (CSC_LINK / WIN_CSC_LINK), or '' */
const certOf = (env) => env.WIN_CSC_LINK || env.CSC_LINK || '';

/**
 * package.json's build config for this build: Studio's resources added and the signing settings. Signing only when a
 * certificate is set; then MODEL3D_PUBLISHER (the certificate's subject name) is checked by the updater against the new
 * installer's signature (win.signtoolOptions.publisherName), so a correctly signed update from someone else is refused.
 * Without a certificate nothing of signing is set: an unsigned build must not ask for a signed update.
 */
function builderConfig(base, env, extraResources = []) {
    const config = { ...base, extraResources };
    const cert = certOf(env);
    const thumbprint = String(env.MODEL3D_CERT_THUMBPRINT || '').replace(/\s/g, '').toUpperCase();
    if (thumbprint && !/^[A-F0-9]{40}$/.test(thumbprint)) throw new Error('Invalid Windows certificate thumbprint');
    if (cert && thumbprint) throw new Error('Choose a Windows store certificate or a CSC_LINK file, not both');
    config.forceCodeSigning = Boolean(cert || thumbprint);
    const publisher = String(env.MODEL3D_PUBLISHER || '').trim();
    if (config.forceCodeSigning && (thumbprint || publisher)) {
        const options = { ...base.win?.signtoolOptions };
        if (thumbprint) options.certificateSha1 = thumbprint;
        if (publisher) options.publisherName = [publisher];
        config.win = { ...base.win, signtoolOptions: options };
    }
    return config;
}

/** Is a CSC_LINK usable: base64, an https address or a file that is there */
const certThere = (cert) => !cert || /^[A-Za-z0-9+/=\s]{200,}$/.test(cert) || /^https:/.test(cert) || fs.existsSync(cert.replace(/^file:\/\//, ''));

/** electron-builder run by this Node itself (no shell, no .cmd: nothing in the arguments is read by cmd.exe) */
const builderCommand = (root, cfg) => ({ file: process.execPath, args: [path.join(root, 'node_modules', 'electron-builder', 'cli.js'), '--publish', 'never', '--config', cfg] });

module.exports = { builderConfig, builderCommand, certOf, certThere };
