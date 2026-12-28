// A client's task package as the site sends it (website areas/delivery/types.ts)
export type Stage = 'production' | 'ready' | 'updating' | 'awaiting' | 'changes' | 'signed';
export type Changes = { added: string[]; revised: string[]; removed: string[] };
/** A sign-off of a partial package: how many shots it held, of how many */
export type SignedPartial = { shots: number; of: number } | null;
export type Shot = { id: string; code: string; file: string; state: 'not-started' | 'progress' | 'review' | 'approved' | 'abandoned'; deadline: string; thumb: boolean; released: boolean; preview: boolean; duration: number | null };
export type Project = {
    id: string; title: string; productionTitle?: string; deadline: string; total: number; approved: number; review: number; pct: number; stage: Stage; signedPartial?: SignedPartial; stale: boolean; decision: string;
    /** which decision that is: a sign-off says what it had seen */ decisionKey: string;
    abandoned?: number; notStarted?: number;
    /** why the delivery files are gone ('' while they are there) */ filesGone: '' | 'auto' | 'you' | 'signed' | 'team';
    /** may sign off and ask for changes (others only look) */ canAct: boolean; archived?: boolean;
    /** with no answer by then the delivery counts as signed off ('' when not counting) */ autoSignoffAt: string;
    /** the files go then, '' when no date is set */ filesDeleteAt?: string;
    delivery: {
        version: string; versionNo?: number; size: number; at: string; partial: boolean; shots?: number; of?: number; changes: Changes | null; unfinished: number | null; abandoned: string[] | null; removedAt?: string;
        /** the changes asked for are being made: this version can be downloaded and get more remarks, not be signed off */ updating?: boolean; keepUntil?: string;
    } | null;
    history: { status: string; at: string; version: string; versionNo?: number; auto: boolean; by: string; note: string; partial?: SignedPartial; reply?: { note: string; at: string } | null }[];
    shots: Shot[];
};
/** What the site did not accept in a change request, with what was typed */
export type Feedback = { field: 'shot' | 'time' | 'note'; shotId: string; seconds: string; note: string };
/** A remark noted down while watching, sent together with the others */
export type Remark = { shotId: string; seconds: string; note: string };
