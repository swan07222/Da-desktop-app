'use strict';

// Optional instrumentation of the disposable site process. Keep route categories,
// SQL operation/table names and elapsed times only. Never log headers or parameters.
const { AsyncLocalStorage } = require('node:async_hooks');
const { Server } = require('node:http');
const { createRequire } = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const { TRIAL_SITE = '', TRIAL_RESULTS = '', MODEL3D_DATABASE_URL = '', HOST } = process.env;
if (HOST !== '127.0.0.1' || new URL(MODEL3D_DATABASE_URL).hostname !== HOST || !TRIAL_RESULTS) {
    throw new Error('Profiling requires the isolated site trial');
}
const pg = createRequire(path.join(TRIAL_SITE, 'package.json'))('pg');
const current = new AsyncLocalStorage();
const data = new Map();
const known = new Set(['/g/work', '/dispatch', '/reviewer', '/reviewer/reasons', '/account', '/briefs',
    '/api/v1/auth/refresh', '/api/v1/auth/me', '/api/v1/auth/logout']);
/** @type {(event: string, ...args: any[]) => boolean} */
const emit = Server.prototype.emit;
Server.prototype.emit = function (event, ...args) {
    if (event !== 'request') return emit.call(this, event, ...args);
    const url = args[0].url.split('?')[0];
    if (url === '/metrics') {
        if (args[0].headers['x-trial-snapshot'] === '1') {
            const summary = Array.from(data, ([key, samples]) => {
                samples.sort((a,b) => a-b);
                return { key, count: samples.length, totalMs: Math.round(samples.reduce((a,b) => a+b, 0)),
                    p95ms: Math.round(samples[Math.ceil(samples.length * .95) - 1] * 10) / 10 };
            });
            fs.writeFileSync(path.join(TRIAL_RESULTS, 'profile.json'), JSON.stringify(summary, null, 2));
        }
        return emit.call(this, event, ...args);
    }
    const label = known.has(url) ? url : url.includes('/uploads') ? 'upload-' + args[0].method : 'other';
    return current.run(label, () => emit.call(this, event, ...args));
};

function measure(proto, method) {
    const original = proto[method];
    proto[method] = function (...args) {
        const route = current.getStore();
        if (!route) return original.apply(this, args);
        const sql = method === 'query' ? String(args[0]?.text || args[0]) : '';
        const table = sql.match(/\b(?:from|into|update)\s+"?([a-z_]+)\b/i)?.[1] || '';
        const operation = sql.match(/^\s*(select|update|insert|delete|begin|commit|rollback)\b/i)?.[1] || 'other';
        const key = route + ' ' + (method === 'connect' ? 'pool' : (operation + ' ' + table).trim().toLowerCase());
        const started = performance.now();
        const record = () => {
            if (!data.has(key)) data.set(key, []);
            data.get(key).push(performance.now() - started);
        };
        const callback = args.at(-1);
        if (typeof callback === 'function') {
            args[args.length - 1] = function (...values) {
                record();
                return callback.apply(this, values);
            };
            return original.apply(this, args);
        }
        const result = original.apply(this, args);
        if (result?.then) result.then(record, record);
        return result;
    };
}
measure(pg.Pool.prototype, 'connect');
measure(pg.Client.prototype, 'query');
