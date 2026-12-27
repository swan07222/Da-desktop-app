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
/** job.json's texts → the most letters each may have (shot.py TEXTS) */
const TEXTS = { blender: 100, qc_version: 100, min_tool_version: 100, notes: 20000, title: 20000 };
const STATUS = { NEW: 'new', WORKING: 'working', PROBLEMS: 'problems', READY: 'ready', BROKEN: 'broken' };
// the problem to stand on, asked of Studio in open.json (nowfile.py read_request): a finding id and a frame
const FINDING_RE = /^[a-z0-9_]{1,60}$/;
const CHECK_RE = /^[0-9A-Za-z_-]{1,40}$/;
const GROUPS = ['you', 'tool', 'eyes', 'video'];   // cards.py GROUPS: the order of the problems on screen
const LEVELS = ['fail', 'warn'];
/** The upload mark the app asked for while Studio held the shot (studio-helper.py mark): Studio writes it into state.json */
const MARK_REQUEST = 'mark-request.json';
/** A mark's "to" when the ZIP went onto a USB stick (upload.py to_usb): its letter */
const DRIVE_RE = /^[A-Za-z]:/;
const DESKS = ['team', 'reviewer'];
/** The ZIPs of this copy the website took: [{ sha, at }] (site.json, written by the app after each upload) */
const sentZips = (site) => (site && Array.isArray(site.sent) ? site.sent.filter((x) => x && typeof x.sha === 'string' && SHA_RE.test(x.sha)).map((x) => ({ sha: x.sha, at: String(x.at || '') })) : []);
/** cards.py section(): fix (a failure, or what the tasker can change), look (judged by eye), other (from the video or the tool) */
const sectionOf = (level, group) => (level === 'fail' || group === 'you' ? 0 : group === 'eyes' ? 1 : 2);

function checkFacts(facts, pkg) {
    const bad = [];
    if (facts.schema !== SCHEMA) bad.push('schema');
    if (facts.package !== pkg) bad.push('package');
    for (const k of ['fix', 'no_video']) if (k in facts && typeof facts[k] !== 'boolean') bad.push(k);
    for (const [k, least] of Object.entries(NUMBERS)) {
        if (k in facts && !((typeof facts[k] === 'number' && Number.isInteger(facts[k])) || typeof facts[k] === 'bigint')) bad.push(k);
        else if (k in facts && Number(facts[k]) < least) bad.push(k);
    }
    if ('fps' in facts && !(typeof facts.fps === 'string' && /^[1-9]\d{0,5}(\/[1-9]\d{0,5})?$/.test(facts.fps))) bad.push('fps');
    for (const [k, most] of Object.entries(TEXTS)) if (k in facts && !(typeof facts[k] === 'string' && [...facts[k]].length <= most)) bad.push(k);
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

/**
 * The shot's progress (shot.py state): state.json, else the version before the last write (state.json.bak). damaged: there is a
 * state.json that cannot be read as one and no good backup; Studio then stops with a message instead of taking it for a new shot
 */
function readState(work) {
    const file = path.join(work, 'state.json');
    const value = readJson(file);
    if (value) return { state: value, damaged: false };
    const before = readJson(`${file}.bak`);
    let there = true;
    try { fs.readFileSync(file); } catch (_) { there = false; } // not there, or another program holds it: not damaged
    return { state: before || {}, damaged: there && !before };
}

/** Job.notes: job.json's, then every text file of review/ in the order of their names */
function notesOf(folder, facts) {
    const texts = [typeof facts.notes === 'string' ? facts.notes : ''];
    const dir = path.join(folder, 'review');
    let names = [];
    try { names = inside(folder, dir) ? fs.readdirSync(dir).filter((n) => /\.txt$/i.test(n)).sort() : []; } catch (_) { names = []; }
    for (const n of names) {
        const p = path.join(dir, n);
        try { if (!isLink(p) && fs.statSync(p).size < 100000) texts.push(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); } catch (_) { /* held by another program */ }
    }
    return texts.map((t) => t.trim()).filter(Boolean).join('\n');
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
    const { state, damaged } = readState(work);
    if (!job.problem && damaged) {
        job.problem = {
            zh: '这个镜头的进度文件损坏了，也没有可用的备份。工作文件没有动。请在 Studio 的“帮助”里生成求助文件，发给分发人员。',
            en: 'This shot\'s progress file is damaged and has no usable backup. Your work file was not touched. Make a help file under Help in Studio and send it to your coordinator.'
        };
    }
    const video = one(path.join(folder, 'target'), VIDEO_TYPES, 'original');
    const start = inside(folder, path.join(folder, 'start.blend')) || one(path.join(folder, 'model_3d'), ['.blend'], pkg);
    // (a shot opened from a file of the tasker's own may have no video: job.json says so)
    /** What the folder lacks: 'video', or 'blend' (a website task brings its video only: the Blender file is added here) */
    let lacks = '';
    if (!job.problem && !video && !job.facts.no_video) { lacks = 'video'; job.problem = { zh: '缺少原片（target 文件夹）。', en: 'The original video (target folder) is missing.' }; }
    else if (!job.problem && !start) { lacks = 'blend'; job.problem = { zh: '缺少起始工程 start.blend。', en: 'The starter file start.blend is missing.' }; }
    const fix = Boolean(job.facts.fix) || isDir(path.join(folder, 'review'));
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
    return { pkg, work, job, fix, state, status, lacks, worked: isFile(blend) };
}

/**
 * One shot for the list. zipSha(path, key): the sha256 of a finished ZIP, or null while it is still being read (the row then
 * shows the ZIP with verifying: true, and the list is told again once it is known)
 */
function readJob(root, folder, own, zipSha, cardWords = null) {
    const { pkg, work, job, fix, state, status, lacks, worked } = jobStatus(folder, own);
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
    /** @type {{ at: string, to: string, pending?: boolean } | null} */
    let marked = zip && mark.zip === zip.name && same(mark.stamp, zip.stamp) && (!mark.sha256 || mark.sha256 === last.zip_sha256) ? { at: String(mark.at || ''), to: String(mark.to || '') } : null;
    if (zip && !marked) {
        // asked while Studio held the shot: shown as handed in, Studio writes it into its state
        const ask = readJson(path.join(work, MARK_REQUEST));
        if (ask && ask.zip === zip.name && same(ask.stamp, zip.stamp) && (!ask.sha256 || ask.sha256 === last.zip_sha256)) marked = { at: String(ask.at || ''), to: String(ask.to || ''), pending: true };
    }
    const site = readJson(path.join(work, 'site.json'));
    const linked = Boolean(site && typeof site.taskId === 'string');
    // the website's checks refused this very ZIP after it was marked, or the tasker took it back from review: not handed in,
    // whatever Studio still has written down
    const refused = Boolean(zip && site && site.refusedZip && site.refusedZip === last.zip_sha256);
    const takenBack = Boolean(zip && site && site.takenBack && site.takenBack === last.zip_sha256);
    // a website task's shot is handed in once the website has it: a copy on a USB stick is not that, and is said apart
    const onStick = marked && linked && DRIVE_RE.test(marked.to) ? marked : null;
    const took = zip && linked ? sentZips(site).find((x) => x.sha === last.zip_sha256) : null;
    let handedIn = onStick ? null : marked;
    if (!handedIn && took) handedIn = { at: took.at, to: 'website' };
    if (refused || takenBack) handedIn = null;
    return {
        top: status === STATUS.PROBLEMS ? topProblem(folder, last, cardWords) : null,
        package: pkg,
        fix,
        // Studio shows a passed shot whose ZIP is gone as still in work (studio.py show_jobs)
        status: status === STATUS.READY && !zip ? STATUS.WORKING : status,
        problem: job.problem ? { zh: job.problem.zh, en: job.problem.en } : null,
        // nobody has worked on it: what it lacks may be brought (a Blender file added, the whole shot fetched again)
        ...(lacks && !worked ? { lacks } : {}),
        notes: notesOf(folder, job.facts).slice(0, 2000),
        check: last.outcome ? { outcome: String(last.outcome), score: typeof last.score === 'number' ? last.score : null } : null,
        zip: zip ? { name: zip.name, size: zip.size, ...(zip.verifying ? { verifying: true } : { sha256: last.zip_sha256 }) } : null,
        handedIn,
        ...(onStick ? { copied: onStick } : {}),
        ...(refused ? { refused } : {}),
        site: linked ? {
            taskId: site.taskId, org: String(site.org || ''), code: String(site.code || ''), downloadedAt: String(site.downloadedAt || ''),
            // the site's version of the upload it came from (review.js: "is there a newer upload?"), and whether it is a fix
            version: String(site.version || ''), mode: site.mode === 'fix' ? 'fix' : '',
            // 'team' | 'reviewer': the review desk a leader or reviewer took it from to fix it themselves ('' : their own task)
            desk: DESKS.includes(site.desk) ? site.desk : '',
            // the return whose words are in the shot (work/tostudio.js readyToFix): a newer one is still to be brought by "Fix"
            ...(site.returned && site.returned.at ? { returnedAt: String(site.returned.at) } : {})
        } : null
    };
}

/**
 * Was this very ZIP made from the copy here? One the website took from it, the ZIP of its last passed check, or the one Studio
 * has marked as uploaded: a returned upload is then this work, and stays where it is
 */
function madeHere(folder, sha) {
    if (!SHA_RE.test(String(sha || ''))) return false;
    const work = path.join(folder, 'work');
    const { state } = readState(work);
    return [...sentZips(readJson(path.join(work, 'site.json'))).map((x) => x.sha), (state.last || {}).zip_sha256, (state.uploaded || {}).sha256].includes(sha);
}

module.exports = { readJob, jobStatus, checkFacts, tooOld, topProblem, madeHere, sentZips, readState, STATUS, FINDING_RE, MARK_REQUEST, SHA_RE, DESKS };
