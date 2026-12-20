'use strict';

// Keep summaries, never file paths, server URLs, auth data or executable retry callbacks.
// A task interrupted by a process exit can only be resumed through the normal task checks.
const crypto = require('crypto');
const { isActive } = require('../shared/shots');
const WEEK = 7 * 86400e3;

function createHistory(settings, api) {
    const owner = () => api.account()?.id && api.downloadScope
        ? crypto.createHash('sha256').update(api.downloadScope()).digest('hex') : '';
    const read = () => {
        const rows = settings.get('transferHistory', []);
        return Array.isArray(rows) ? rows.filter(x => x && Date.now() - x.at < WEEK) : [];
    };
    function record(x) {
        const task = x.taskId && (x.studio || x.kind === 'up');
        if (isActive(x.state) && !(task && x.state === 'queued' && !x.received)) return;
        const scope = owner();
        if (!scope) return;
        const entry = {
            scope, id: x.id, name: x.name, kind: x.kind, at: Date.now(), total: x.total,
            state: isActive(x.state) ? 'interrupted' : x.state,
            ...(task ? { taskId: x.taskId, pkg: x.studioPackage, unchecked: x.unchecked } : {})
        };
        const rows = read().filter(r => r.id !== x.id && !(task && r.scope === scope &&
            r.state === 'interrupted' && r.taskId === x.taskId && r.kind === x.kind));
        settings.set('transferHistory', [entry, ...rows].slice(0, 200));
    }
    function list(queue) {
        const scope = owner();
        if (!scope) return [];
        return read().filter(x => x.scope === scope && !isActive(queue.get(x.id)?.info.state))
            .map(({ scope: _, ...item }) => item);
    }
    function clear(queue) {
        const scope = owner();
        settings.set('transferHistory', read().filter(x => x.scope !== scope || isActive(queue.get(x.id)?.info.state)));
    }
    return { record, list, clear };
}

module.exports = { createHistory };
