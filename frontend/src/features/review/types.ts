import type { History, Mark, NotePart } from '../../shared/ui/review';

/** The two review desks: the project's (reviewers, admins) and the team's (team leaders, team reviewers) */
export type Desk = 'reviewer' | 'team';
export type Which = { desk: Desk; taskId: string };

/** One upload to review, as the main process gives it (review.open: backend/team/decide.js shotOf) */
export type Upload = Which & {
    /** its page on the website, and the upload's file (for Studio) */
    website: string; url: string;
    shot: string; code: string; project: string; worker: string; fixedBy: string;
    revision: number; at: string; test: boolean; fps: number;
    /** the version on screen, and what was decided about it when it was opened: both go back with the decision */
    submission: string; stamp: string;
    /** '' when the upload has none */
    compare: string; source: string; marksUrl: string;
    /** lock: opening it takes it; canLock: it may be taken to change a decision; canTake: from someone else */
    lock: boolean; canLock: boolean; canTake: boolean;
    locked: boolean; viewOnly: boolean; own: boolean; overruled: boolean;
    canFix: boolean; paid: boolean; notAttempt: boolean; thirdReturn: boolean; returns: number;
    checks: { warnings: string[]; unverified: string[] };
    scores: { differ: boolean; site: number | null; studio: number | null; unchecked: boolean };
    review: { status: string; by: string; at: string; clientRepair: boolean; note: string; types: string; parts: NotePart[]; marks: Mark[] } | null;
    /** the tasker asked for a second check of a return */
    appeal: { at: string; reason: NotePart[]; firstIsMe: boolean; firstReasons: string; firstNote: NotePart[] } | null;
    /** the problem types to pick from; null in a second check (it keeps the first decision's) */
    reasons: { list: { key: string; text: string }[]; picked: string[] } | null;
    clientNotes: string[];
    history: History;
    /** the next waiting shot of this desk (as of when this one was opened), and how many wait besides this one */
    next: Which | null; left: number;
};

/** A frame marked here, not sent yet: the picture as a JPEG data URL */
export type DraftMark = { image: string; t: number; note: string };
/** What the reviewer has written so far */
export type Draft = { note: string; reasons: string[]; notAttempt: boolean; marks: DraftMark[] };
