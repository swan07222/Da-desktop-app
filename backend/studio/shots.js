// @ts-check
'use strict';

// One shot, the way Studio reads it (addon/model3d_studio/jobs.py Job.status, upload.py finished_zip / uploaded), from the same
// files. Kept apart from studio.js so the golden test can hold it next to Studio's own Python.

const fs = require('fs');
const path = require('path');
const { isLink, isDir, isFile } = require('../shared/fsutil');
const { readJson, same, inside, fileStamp, numbers, compareNumbers } = require('./files');

const VIDEO_TYPES = ['.mp4', '.mov', '.mkv', '.avi', '.m4v'];
const SHA_RE = /^[0-9a-f]{64}$/;
const SCHEMA = 1;
const NUMBERS = { frames: 1, width: 2, height: 2, characters: 0 };
const TEXTS = ['blender', 'qc_version', 'min_tool_version', 'notes'];
const STATUS = { NEW: 'new', WORKING: 'working', PROBLEMS: 'problems', READY: 'ready', BROKEN: 'broken' };
// the problem to stand on, asked of Studio in open.json (nowfile.py read_request): a finding id and a frame
const FINDING_RE = /^[a-z0-9_]{1,60}$/;
const CHECK_RE = /^[0-9A-Za-z_-]{1,40}$/;
const GROUPS = ['you', 'tool', 'eyes', 'video'];   // cards.py GROUPS: the order of the problems on screen
const LEVELS = ['fail', 'warn'];
/** The upload mark the app asked for while Studio held the shot (studio-helper.py mark): Studio writes it into state.json */
const MARK_REQUEST = 'mark-request.json';
/** cards.py section(): fix (a failure, or what the tasker can change), look (judged by eye), other (from the video or the tool) */
const sectionOf = (level, group) => (level === 'fail' || group === 'you' ? 0 : group === 'eyes' ? 1 : 2);

function checkFacts(facts, pkg) {
    const bad = [];
    if (facts.schema !== SCHEMA) bad.push('schema');
    if (facts.package !== pkg) bad.push('package');
    if ('fix' in facts && typeof facts.fix !== 'boolean') bad.push('fix');
    for (const [k, least] of Object.entries(NUMBERS)) {
        if (k in facts && !((typeof facts[k] === 'number' && Number.isInteger(facts[k])) || typeof facts[k] === 'bigint')) bad.push(k);
        else if (k in facts && Number(facts[k]) < least) bad.push(k);
    }
    if ('fps' in facts && !(typeof facts.fps === 'string' && /^[1-9]\d{0,5}(\/[1-9]\d{0,5})?$/.test(facts.fps))) bad.push('fps');
    for (const k of TEXTS) if (k in facts && !(typeof facts[k] === 'string' && facts[k].length <= 20000)) bad.push(k);
    const h = 'sha256' in facts ? facts.sha256 : {};
    if (!h || typeof h !== 'object' || Array.isArray(h) || Object.keys(h).some((k) => k !== 'start' && k !== 'video') || Object.values(h).some((v) => typeof v !== 'string' || !SHA_RE.test(v))) bad.push('sha256');
    return bad;
}

function tooOld(facts, own) {
    const need = facts.min_tool_version;
    if (need && own.tool && compareNumbers(numbers(need), numbers(own.tool)) > 0) {
        return { zh: `这个镜头需要 Ybtianke Studio ${need} 或更新版本，这个工具是 ${own.tool}。`, en: `This shot needs Ybtianke Studio ${need} or newer; this one is ${own.tool}.` };
    }
    const qc = facts.qc_version;
    if (qc && own.qc && compareNumbers(numbers(qc), numbers(own.qc)) !== 0) {
        return { zh: `网站用 QC ${qc} 检查，这个工具里是 QC ${own.qc}，结果会不一样。`, en: `The site checks with QC ${qc}; this Studio has QC ${own.qc}, so the results would differ.` };
    }
    return null;
}

/**
 * The problem to start with for the last check of a shot, read from that check's result.json: failures before warnings, then the
 * section (fix, look, other), then the group, as cards.py cards() orders them; its tie-break by the points a part of the score
 * lost is not repeated here (result.json has no scores of parts). The app names this card to Studio (open.json), so the row and
 * where Studio lands always agree. The words are the card's title from addon/model3d_studio/cards.json:
 * { id, level, title: { zh, en } | null, count } or null. Nothing is guessed when the result is not there.
 */
function topProblem(folder, last, cardWords) {
    const check = last && typeof last.check === 'string' && CHECK_RE.test(last.check) ? last.check : '';
    if (!check) return null;
    const file = path.join(folder, 'work', 'checks', check, 'result.json');
    const result = inside(folder, file) ? readJson(file) : null;
    const found = result && Array.isArray(result.findings)
        ? result.findings.filter((f) => f && typeof f === 'object' && typeof f.id === 'string' && FINDING_RE.test(f.id) && LEVELS.includes(f.level)) : [];
    if (!found.length) return null;
    const entry = (id) => {
        const cards = (cardWords && cardWords.cards) || {};
        const e = cards[id] || (cardWords && cardWords.fallback) || null;
        return e ? { ...((cardWords.shared || {})[e.same] || {}), ...e } : null;
    };
    const rank = (f) => {
        const group = (entry(f.id) || {}).group;
        return [LEVELS.indexOf(f.level), sectionOf(f.level, group), Math.max(0, GROUPS.indexOf(group))];
    };
    const first = [...found].sort((a, b) => { const x = rank(a); const y = rank(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; })[0];
    const title = (entry(first.id) || {}).title;
    return {
        id: first.id,
        level: first.level,
        title: Array.isArray(title) && typeof title[0] === 'string' && typeof title[1] === 'string' ? { zh: title[0], en: title[1] } : null,
        count: found.length
    };
}

/** Job.status: new | working | problems | ready | broken, and what it is read from */
function jobStatus(folder, own) {
    const pkg = path.basename(folder);
    const work = path.join(folder, 'work');
    const blend = path.join(work, `${pkg}.blend`);
    /** @type {{ problem: { zh: string, en: string, details?: string } | null, facts: any }} */
    const job = { problem: null, facts: {} };
    const factsFile = path.join(folder, 'job.json');
    if (fs.existsSync(factsFile)) {
        const facts = inside(folder, factsFile) ? readJson(factsFile) : null;
        const bad = facts === null ? ['JSON'] : checkFacts(facts, pkg);
        if (bad.length) job.problem = { zh: '任务说明 job.json 有误，请向分发人员重新要一份。', en: 'job.json is damaged. Ask your coordinator for a new copy.', details: bad.join(', ') };
        else { job.facts = facts; job.problem = tooOld(facts, own); }
    }
    const one = (dir, types, first) => {
        if (!inside(folder, dir)) return null;
        let files = [];
        try { files = fs.readdirSync(dir).sort().map((n) => path.join(dir, n)).filter((p) => types.includes(path.extname(p).toLowerCase()) && !isLink(p) && fs.statSync(p).isFile()); } catch (_) { files = []; }
        return files.find((p) => path.parse(p).name === first) || (files.length === 1 ? files[0] : null);
    };
    const video = one(path.join(folder, 'target'), VIDEO_TYPES, 'original');
    const start = inside(folder, path.join(folder, 'start.blend')) || one(path.join(folder, 'model_3d'), ['.blend'], pkg);
    if (!job.problem && !video) job.problem = { zh: '缺少原片（target 文件夹）。', en: 'The original video (target folder) is missing.' };
    else if (!job.problem && !start) job.problem = { zh: '缺少起始工程 start.blend。', en: 'The starter file start.blend is missing.' };
    const fix = Boolean(job.facts.fix) || isDir(path.join(folder, 'review'));
    const state = readJson(path.join(work, 'state.json'), {});
    const stamp = () => ({ scene: fileStamp(blend), video: fileStamp(video), links: state.links || {}, qc: own.qc ?? null, repair: fix, installation: own.installation ?? null });
    let status;
    if (job.problem) status = STATUS.BROKEN;
    else if (!isFile(blend)) status = STATUS.NEW;
    else if (state.running || fs.existsSync(path.join(work, 'publishing.json'))) status = STATUS.WORKING;
    else {
        const last = state.last || {};
        status = STATUS.WORKING;
        if (last.stamp && same(last.stamp, stamp())) {
            if (last.outcome === 'passed') status = STATUS.READY;
            else if (last.outcome === 'problems') status = STATUS.PROBLEMS;
        }
    }
    return { pkg, work, job, fix, state, status };
}

/**
 * One shot for the list. zipSha(path, key): the sha256 of a finished ZIP, or null while it is still being read (the row then
 * shows the ZIP with verifying: true, and the list is told again once it is known)
 */
function readJob(root, folder, own, zipSha, cardWords = null) {
    const { pkg, work, job, fix, state, status } = jobStatus(folder, own);
    const last = state.last || {};
    // upload.finished_zip: the ZIP of the last passed check, still whole in finished/
    let zip = null;
    if (status === STATUS.READY && last.zip_sha256 && last.zip && last.zip === `${pkg}${fix ? '-repair' : ''}.zip`) {
        const p = path.join(root, 'finished', last.zip);
        try {
            const s = fs.statSync(p, { bigint: true });
            if (!isLink(p) && s.isFile() && Number(s.size) === Number(last.zip_bytes)) {
                const sha = zipSha(p, `${p}|${s.size}|${s.mtimeNs}`);
                if (sha === null || sha === last.zip_sha256) zip = { path: p, name: last.zip, size: Number(s.size), stamp: [Number(s.size), s.mtimeNs], verifying: sha === null };
            }
        } catch (_) { zip = null; }
    }
    const mark = state.uploaded || {};
    let handedIn = zip && mark.zip === zip.name && same(mark.stamp, zip.stamp) && (!mark.sha256 || mark.sha256 === last.zip_sha256) ? { at: String(mark.at || ''), to: String(mark.to || '') } : null;
    if (zip && !handedIn) {
        // asked while Studio held the shot: shown as handed in, Studio writes it into its state
        const ask = readJson(path.join(work, MARK_REQUEST));
        if (ask && ask.zip === zip.name && same(ask.stamp, zip.stamp) && (!ask.sha256 || ask.sha256 === last.zip_sha256)) handedIn = { at: String(ask.at || ''), to: String(ask.to || ''), pending: true };
    }
    const site = readJson(path.join(work, 'site.json'));
    // the website's checks refused this very ZIP after it was marked: not handed in, whatever Studio still has written down
    const refused = Boolean(zip && site && site.refusedZip && site.refusedZip === last.zip_sha256);
    if (refused) handedIn = null;
    return {
        top: status === STATUS.PROBLEMS ? topProblem(folder, last, cardWords) : null,
        package: pkg,
        fix,
        // Studio shows a passed shot whose ZIP is gone as still in work (studio.py show_jobs)
        status: status === STATUS.READY && !zip ? STATUS.WORKING : status,
        problem: job.problem ? { zh: job.problem.zh, en: job.problem.en } : null,
        notes: typeof job.facts.notes === 'string' ? job.facts.notes.slice(0, 2000) : '',
        check: last.outcome ? { outcome: String(last.outcome), score: typeof last.score === 'number' ? last.score : null } : null,
        zip: zip ? { name: zip.name, size: zip.size, ...(zip.verifying ? { verifying: true } : { sha256: last.zip_sha256 }) } : null,
        handedIn,
        ...(refused ? { refused } : {}),
        site: site && typeof site.taskId === 'string' ? {
            taskId: site.taskId, org: String(site.org || ''), code: String(site.code || ''), downloadedAt: String(site.downloadedAt || ''),
            // the site's version of the upload it came from (review.js: "is there a newer upload?"), and whether it is a fix
            version: String(site.version || ''), mode: site.mode === 'fix' ? 'fix' : ''
        } : null
    };
}

module.exports = { readJob, jobStatus, checkFacts, tooOld, topProblem, STATUS, FINDING_RE, MARK_REQUEST };
