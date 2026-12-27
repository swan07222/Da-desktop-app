// Reviewing one upload: the website's rules for who may decide, what a return needs and what is asked first (website
// frontend/app/src/areas/review/Decision.tsx), and the small sums of the player. No screen here: test/review-fixes.test.js runs it.
import type { ReviewItem } from './review';
import type { Desk, Draft, DraftMark, Upload, Which } from './types';

/** The site takes at most this many marked frames, and this much note */
export const MAX_MARKS = 12;
export const MAX_NOTE = 2000;

// ---------- the address of one upload's screen ----------
const ID = /^[A-Za-z0-9_.:-]{1,120}$/;
export const LIST = '/desk/review';
export const shotHref = (x: Which) => `${LIST}?desk=${x.desk}&shot=${encodeURIComponent(x.taskId)}`;
/** The upload an address names; null: the list */
export function shotAt(search: string): Which | null {
    const q = new URLSearchParams(search);
    const desk = q.get('desk');
    const taskId = q.get('shot') || '';
    return (desk === 'reviewer' || desk === 'team') && ID.test(taskId) ? { desk: desk as Desk, taskId } : null;
}

// ---------- the decision ----------
/** This version was decided already, and no second check of it was asked for */
export const isDecided = (p: Upload) => p.review?.status === 'approved' || (p.review?.status === 'rejected' && !p.appeal && !p.review.clientRepair);

export type Closed = '' | 'locked' | 'viewOnly' | 'own' | 'overruled' | 'firstIsMe' | 'clientRepair' | 'decided';
/** Why this person can only look ('' : they may decide). changing: "Change decision" was pressed */
export function closedWhy(p: Upload, changing = false): Closed {
    if (p.locked) return 'locked';
    if (p.viewOnly) return 'viewOnly';
    if (p.own) return 'own';
    if (p.overruled) return 'overruled';
    if (p.appeal?.firstIsMe) return 'firstIsMe';
    if (p.review?.clientRepair) return 'clientRepair';
    return isDecided(p) && !changing ? 'decided' : '';
}

/** What the form starts with: the decision as it stands (a second check starts empty) */
export const firstDraft = (p: Upload): Draft => ({ note: !p.appeal && p.review ? p.review.note : '', reasons: p.reasons?.picked ?? [], notAttempt: p.notAttempt, marks: [] });

/** What a return still needs. A second check keeps the first decision's problem types */
export function missing(p: Upload, d: Pick<Draft, 'note' | 'reasons'>): ('reasons' | 'note')[] {
    const out: ('reasons' | 'note')[] = [];
    if (p.reasons && !d.reasons.length) out.push('reasons');
    if (!d.note.trim()) out.push('note');
    return out;
}

export type Doubts = { redline: boolean; types: string[]; marks: number; warnings: number };
/** Signs that this should not simply be approved: problems ticked or marked, or warnings of the file check. null: none */
export function doubts(p: Upload, d: Pick<Draft, 'reasons' | 'marks'>): Doubts | null {
    const ticked = (p.reasons?.list ?? []).filter((r) => d.reasons.includes(r.key));
    const out = { redline: ticked.some((r) => r.key === 'redline'), types: ticked.filter((r) => r.key !== 'redline').map((r) => r.text), marks: d.marks.length, warnings: p.checks.warnings.length };
    return out.redline || out.types.length || out.marks || out.warnings ? out : null;
}

/** Returning it now is this tasker's third return of the shot, which halves their pay: asked first (a second check does not count) */
export const asksThird = (p: Upload) => p.thirdReturn && !p.appeal;
/** "Not a real attempt" (half pay) is the project's decision, on a shot that was not approved before */
export const canBeNoAttempt = (p: Upload) => p.desk === 'reviewer' && !p.appeal && p.review?.status !== 'approved';

/** A listed upload this person can decide now */
export const waitsForMe = (x: ReviewItem) => x.state === 'pending' && x.canReview && !x.waitsOther && !x.busyBy;
/**
 * The shot to open after a decision: the one the site named next when it is still free (it may be beyond the rows listed), else
 * the first free one of the same desk, then of the other. null: nothing waits
 */
export function nextShot(site: Which | null, list: { items: ReviewItem[]; more: number }, done: Which): Which | null {
    const same = (x: Which, y: Which) => x.desk === y.desk && x.taskId === y.taskId;
    const free = list.items.filter((x) => waitsForMe(x) && !x.general && x.taskId !== done.taskId);
    if (site && !same(site, done) && (free.some((x) => same(x, site)) || (list.more > 0 && !list.items.some((x) => x.taskId === site.taskId)))) return site;
    const next = free.find((x) => x.desk === done.desk) ?? free[0];
    return next ? { desk: next.desk, taskId: next.taskId } : null;
}

// ---------- times ----------
/** mm:ss.cc: written this way in a note, a time jumps the video where the note is shown */
export function clock(sec: number) {
    const c = Math.round(Math.max(0, sec || 0) * 100);
    const two = (n: number) => String(n).padStart(2, '0');
    return `${two(Math.floor(c / 6000))}:${two(Math.floor(c / 100) % 60)}.${two(c % 100)}`;
}
const TIME = /(\d{1,3}):(\d{2})\.(\d{2})/g;
/** The times written in a note, in seconds */
export const timesIn = (note: string) => [...note.matchAll(TIME)].map((m) => Number(m[1]) * 60 + Number(m[2]) + Number(m[3]) / 100);

/** The note with a marked frame's time and words on a line of their own (once) */
export function withMark(note: string, m: Pick<DraftMark, 't' | 'note'>) {
    const at = clock(m.t);
    if (note.includes(at)) return note;
    return `${note}${note && !note.endsWith('\n') ? '\n' : ''}${`${at} ${m.note}`.trim()}`.slice(0, MAX_NOTE);
}

// Frames by their middle: a time is sent and written in hundredths of a second, and one cut from the edge of a frame would point
// at the frame before it
const EDGE = 1e-3;
export const frameAt = (t: number, fps: number) => Math.max(0, Math.floor(t * fps + EDGE));
export const middleOf = (frame: number, fps: number) => (frame + 0.5) / fps;
/** Where n frames on from t is; no frame rate known: a twenty-fourth of a second */
export function stepFrame(t: number, n: number, fps: number, duration: number) {
    const rate = fps > 0 ? fps : 24;
    const last = duration > 0 ? Math.max(0, Math.ceil(duration * rate - EDGE) - 1) : Infinity;
    return middleOf(Math.min(last, Math.max(0, frameAt(t, rate) + n)), rate);
}
/** The time a mark is sent with: the middle of the frame on screen */
export const markTime = (t: number, fps: number) => Math.round((fps > 0 ? middleOf(frameAt(t, fps), fps) : t) * 100) / 100;
