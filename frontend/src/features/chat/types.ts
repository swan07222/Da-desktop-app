/** What the chat holds: conversations, messages, and what is being written or sent (state.ts) */
export type Member = { id: string; name: string; photo: string; online?: boolean; lastSeen?: string | null };

/** Group: how far another member has read; they read message s when from < s <= read (from: where they joined or cleared) */
export type ReadMark = { id: string; read: number; from: number };

export type Last = { seq: number; from: string; fromName?: string; at: string; text: string; file: string; voice?: boolean; recalled?: boolean; system?: string };

export type Conv = {
    id: string; type: string; title: string; initials: string; photo: string; members: Member[];
    seq: number; last: Last | null;
    unread: number; typing: string[]; peerRead: number; readBy?: ReadMark[];
    online?: boolean; lastSeen?: string | null; projectId?: string; projectUrl?: string; owner?: string;
};

type SystemInfo = { kind: 'delivery' | 'approved' | 'changes' | string; by?: string; note?: string; shot?: string; auto?: boolean; url: string };
type MsgFile = { name: string; size: number; image: boolean; audio?: boolean; expired?: boolean };

/** The message a reply answers, as the site shows it on the reply */
export type Reply = { seq: number; from: string; fromName?: string; text: string; file: string; voice?: boolean; image?: boolean };

/** One emoji on a message: how many, whether I am one of them, and who (first few names) */
export type Reaction = { emoji: string; count: number; mine: boolean; names?: string[] };

export type Msg = {
    seq: number; id?: string; from: string; fromName?: string; fromPhoto?: string; at: string; text: string; file: MsgFile | null;
    fileExpired?: boolean; editedAt?: string; shots?: string[]; recalled?: boolean; recalledAt?: string | null;
    original?: { text: string; file: { name: string; size: number } | null; shots: string[] };
    system?: SystemInfo; changeUntil?: string;
    reply?: Reply | null; forwarded?: { from: string; fromName?: string } | null; reactions?: Reaction[]; voice?: { ms: number } | null;
    /** the cid it was sent with (only if the site sends it back): matches it to the message shown while sending */
    clientId?: string;
};

/** A shot as the reader may see it (GET /chat/api/shots) */
export type Shot = { id: string; projectId: string; projectTitle: string; code: string; status: string; label: string; thumbnail: string | null; url: string };

/** A file picked in the main process's own dialog: only its path comes here (granted to be sent, as a dropped file's is) */
export type Picked = { path: string; name: string; size: number; type: string };
export type Attachment = File | Picked;

/** cid: made here once per message, sent again on a retry so the server keeps one copy */
export type Pending = { after?: number; key: number; conv: string; at: string; text: string; file: Attachment | null; shots: Shot[]; progress: number; failed: boolean; cid: string; mentions?: string[]; reply?: Reply | null; voice?: number };

export type Draft = { text: string; file: Attachment | null; shots: Shot[] };

/** The message being edited in the box; saved: what the box held before */
export type Editing = { conv: string; seq: number; saved: string };

export type State = {
    convs: Conv[];
    ready: boolean;
    current: string;
    msgs: Record<string, Msg[]>;
    more: Record<string, boolean>;
    /** the messages loaded stop before the newest (an old search result was opened): newer ones are loaded or jumped to */
    behind: Record<string, boolean>;
    /** conversations whose messages did not load: why, and whether to try again by itself */
    failed: Record<string, { text: string; again: boolean }>;
    pending: Pending[];
    /** conversations where someone @mentioned me, until read */
    mentions: Record<string, boolean>;
    drafts: Record<string, Draft>;
    notice: string;
    /** goes up when the message list has to show its end */
    toEnd: number;
    /** goes up when a conversation has been loaded */
    opened: number;
    editing: Editing | null;
    /** a message to show and mark for a moment (a search result) */
    focus: { conv: string; seq: number; n: number } | null;
    /** shot cards by id (null: not found / not allowed) */
    shots: Record<string, Shot | null>;
    /** shot codes as found for one conversation: conv → CODE → card */
    codes: Record<string, Record<string, Shot | null>>;
    replies: string[] | null;
    pins: string[];
    /** the message being answered, per conversation */
    replying: Record<string, Reply>;
    /** the largest file this person may attach, in bytes */
    maxFile: number;
};
