'use strict';

// What the reviewer asked for on a returned task, put where Studio reads it (addon/model3d_studio/notes.py requests, shot.py notes and
// marks): jobs/<shot>/review/notes.txt, one request a line (a line ending in a colon only introduces the ones below it; a time in a
// line leads Studio to that moment), and the frames they drew on as mark-1.jpg … The folder itself is Studio's sign of a repair

const fs = require('fs');
const path = require('path');
const { isDir, isLink } = require('../shared/fsutil');
const { validId } = require('../shared/rules');
const { limitedBytes, discard } = require('../net/response');
const { renameRetry, writeDurable } = require('./files');

/** A marked frame at most (the site stores JPEG or PNG of a video frame) */
const MARK_BYTES = 16 * 1024 * 1024;
const MARKS_MOST = 24;
/** The files of an earlier return: its words and its pictures */
const OURS_RE = /\.txt$|^mark-.*\.(?:jpe?g|png)$/i;

/** review: the task row's { reasons, note: [{ text }], marks: [{ t, note }] }; pictures: which marks have a file → the lines of notes.txt */
function noteLines(review, lang, pictures = []) {
    const zh = lang !== 'en';
    const reasons = String(review.reasons || '').trim().replace(/[:：]+$/, '');
    const lines = [zh ? `审核要求修改${reasons ? `（${reasons}）` : ''}：` : `The reviewer asks for changes${reasons ? ` (${reasons})` : ''}:`];
    const note = (Array.isArray(review.note) ? review.note : []).map((p) => String((p && p.text) || '')).join('');
    lines.push(...note.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
    (review.marks || []).slice(0, MARKS_MOST).forEach((m, i) => {
        const at = Math.max(0, Number(m.t) || 0).toFixed(2);
        const words = String(m.note || '').replace(/\s+/g, ' ').trim() || (pictures[i] ? (zh ? '见图' : 'see the picture') : '');
        const what = pictures[i] ? (zh ? `图 ${i + 1}，${at} 秒` : `Picture ${i + 1}, ${at} s`) : (zh ? `${at} 秒` : `${at} s`);
        if (words) lines.push(`${what}${zh ? '：' : ': '}${words}`);
    });
    return lines;
}

/** One marked frame's picture → { bytes, type: '.jpg' | '.png' }, null when it cannot be had now */
async function picture(api, url, signal) {
    try {
        const r = await api.authed(url, { headers: { Accept: 'image/*' }, timeoutMs: 30_000, signal });
        const bytes = r.status === 200 && !(api.gate && api.gate(r)) ? await limitedBytes(r, MARK_BYTES) : null;
        if (!bytes) { await discard(r); return null; }
        if (bytes[0] === 0xff && bytes[1] === 0xd8) return { bytes, type: '.jpg' };
        return bytes.subarray(1, 4).toString('latin1') === 'PNG' ? { bytes, type: '.png' } : null;
    } catch (err) {
        if (signal && signal.aborted) throw err;
        return null;
    }
}

/**
 * The reviewer's words and pictures into the shot's review folder. base: the task's address (its pictures are under …/marks/<id>);
 * keep: what is there belongs to an earlier return, and moves to work/earlier-review/. → how many pictures were saved
 */
async function writeReviewNotes({ api, base, folder, review, lang, keep = false, signal = undefined }) {
    const dir = path.join(folder, 'review');
    if (isLink(folder) || isLink(dir)) throw new Error('a shot folder cannot be a link');
    const marks = (Array.isArray(review && review.marks) ? review.marks : []).slice(0, MARKS_MOST);
    // fetched first: what is there stays until the new words can take its place
    const pictures = await Promise.all(marks.map((m) => (m && validId(String(m.id || '')) ? picture(api, `${base}/marks/${encodeURIComponent(m.id)}`, signal) : null)));
    fs.mkdirSync(dir, { recursive: true });
    if (!review) return 0;
    const old = fs.readdirSync(dir).filter((n) => OURS_RE.test(n) && !isDir(path.join(dir, n)));
    const aside = path.join(folder, 'work', 'earlier-review', new Date().toISOString().replace(/[:.]/g, '-'));
    if (keep && old.length) fs.mkdirSync(aside, { recursive: true });
    for (const n of old) {
        if (keep) renameRetry(path.join(dir, n), path.join(aside, n));
        else if (n !== 'notes.txt') fs.rmSync(path.join(dir, n), { force: true });
    }
    // (Studio shows them in the order of their names)
    const digits = String(marks.length).length;
    pictures.forEach((p, i) => { if (p) fs.writeFileSync(path.join(dir, `mark-${String(i + 1).padStart(digits, '0')}${p.type}`), p.bytes); });
    // last: Studio shows new words at once, and their pictures are there by then
    writeDurable(path.join(dir, 'notes.txt'), `${noteLines({ ...review, marks }, lang, pictures).join('\n')}\n`);
    return pictures.filter(Boolean).length;
}

module.exports = { writeReviewNotes, noteLines };
