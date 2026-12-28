// The window's only way out: window.m3d (backend/preload.js). Every call goes to the main process, which talks to the website.
// The channel and event lists are backend/app/channels.js; test/bridge.test.js checks that this file and the preload name
// the same ones.
import type { Conv, Msg } from '../../features/chat/store';
import type { TeamNowAnswer } from '../../features/team/teamNow';

export type Channel =
    | 'app.info' | 'app.setSite' | 'app.setLang' | 'app.setTheme' | 'app.setNotify' | 'app.setStartAtLogin' | 'app.checkUpdate' | 'app.installUpdate'
    | 'app.openExternal' | 'app.showItem' | 'app.retry'
    | 'auth.resume' | 'auth.login' | 'auth.twoFactor' | 'auth.code' | 'auth.join' | 'auth.resend' | 'auth.verify' | 'auth.me' | 'auth.logout' | 'auth.canBriefs' | 'auth.passwordForm' | 'auth.setPassword'
    | 'chat.list' | 'chat.messages' | 'chat.send' | 'chat.sendFile' | 'chat.sendData' | 'app.alert' | 'chat.read' | 'chat.translate' | 'chat.typing' | 'chat.download' | 'chat.image'
    | 'notices.list' | 'notices.read'
    | 'work.page' | 'work.claim' | 'work.download' | 'work.upload' | 'work.sendFile' | 'work.withdraw' | 'work.toStudio' | 'work.fromStudio'
    | 'studio.state' | 'studio.list' | 'studio.add' | 'studio.addBlend' | 'studio.open' | 'studio.drives' | 'studio.handIn' | 'studio.remove' | 'studio.forceClose' | 'studio.selftest' | 'studio.update'
    | 'studio.goBack' | 'studio.guide' | 'studio.folder' | 'studio.now' | 'studio.review'
    | 'team.now'
    | 'briefs.list' | 'briefs.get' | 'briefs.feedback' | 'briefs.sample' | 'briefs.file'
    | 'transfer.history' | 'transfer.recover' | 'transfer.pause' | 'transfer.limit' | 'transfer.list' | 'transfer.cancel' | 'transfer.clear' | 'transfer.retry'
    | 'site.visit' | 'site.call' | 'site.download'
    | 'work.toStudioAll' | 'work.size' | 'studio.matchTasks' | 'studio.link' | 'studio.askedUpload' | 'studio.updateCheck' | 'studio.updateFromSite' | 'chat.pin'
    | 'chat.studioShot' | 'meet.available' | 'auth.logoutCheck' | 'app.setLast' | 'app.setPcName' | 'app.chooseDownloads' | 'app.setReportErrors' | 'app.reportError' | 'app.goBack'
    | 'me.scores' | 'team.day' | 'team.dayCsv' | 'review.list' | 'review.open' | 'review.lock' | 'review.decide' | 'app.setInCall' | 'site.cancel' | 'site.kept'
    | 'chat.pickFile' | 'chat.drafts' | 'chat.saveDraft' | 'chat.unsent' | 'chat.saveUnsent' | 'call.ring' | 'call.ringEnd';

/** What each event from the main process carries (backend/index.js and its modules send them) */
export type EventMap = {
    live: { event: string; data: Record<string, unknown> };
    'live-state': boolean;
    /** zh, en: words that help with this trouble (a wrong clock, a proxy …), when there are some */
    net: { online?: boolean; zh?: string; en?: string } | boolean;
    unread: number | { n?: number; unread?: number; total?: number };
    transfer: Transfer;
    update: UpdateStatus;
    /** why: 'ended' when the site no longer took the sign-in; '' or 'replaced' for one the person ended */
    'signed-out': { why?: string };
    /** the site wants a password chosen before anything else */
    'password-needed': Record<string, never>;
    open: { screen?: string; id?: string; taskId?: string; package?: string; next?: string };
    'chat-file': { id: string; cid?: string; name: string; size: number };
    'brief-sample': { id: string; name: string; size: number };
    /** what changed in Studio ('shots', 'state', …) */
    studio: unknown;
    'studio-now': NowShared;
    'team-now': TeamNowAnswer;
    'chat-list': { conversations?: Conv[] };
    /** after: they follow this one (what came since); changed: edited, recalled or reacted to, to renew where they are shown */
    'chat-messages': { id?: string; messages?: Msg[]; after?: number; changed?: boolean };
    'studio-opening': { package?: string; state?: string; zh?: string; en?: string };
    'chat-mention': { id?: string; seq?: number; from?: string; fromName?: string };
    /** a file going out (site.call with an id, a chat file by its cid): bytes sent so far */
    upload: { id: string; loaded: number; total: number };
    /** the window was shown, or hidden to the tray / minimised (document.hidden does not tell: backend/app/presence.js) */
    'window-shown': { shown: boolean };
    /** a button pressed on the notification of a ringing call (backend/app/ring.js) */
    'call-action': { id: string; action: 'answer' | 'decline' };
};
export type EventName = keyof EventMap;

declare global {
    interface Window {
        m3d: {
            invoke(channel: Channel, ...args: unknown[]): Promise<unknown>;
            on<K extends EventName>(event: K, cb: (data: EventMap[K]) => void): () => void;
            /** the path of a file the person dropped, pasted or picked ('' when it is not on disk) */
            pathOf?(file: File): string;
        };
    }
    /** The window's own events between screens */
    interface WindowEventMap {
        'm3d:studio-closed': CustomEvent<{ taskId?: string; next?: string }>;
        'm3d:compose': Event;
        'm3d:lang': Event;
    }
}

/** zh, en: the main process's own words for it, when it has some */
export type BridgeError = { status: number; code: string; message: string; retryAfter?: number; zh?: string; en?: string; /** refused until this project's guide is read */ guide?: string };

export const call = <T = unknown>(channel: Channel, ...args: unknown[]) => window.m3d.invoke(channel, ...args) as Promise<T>;
export const on = <K extends EventName>(event: K, cb: (data: EventMap[K]) => void) => window.m3d.on(event, cb);
/** The path of a file the person gave the window ('' when it has none: a pasted picture, an older app) */
export const pathOf = (file: File) => { try { return window.m3d.pathOf?.(file) || ''; } catch { return ''; } };

export const isUnknownChannel = (e: unknown) => Boolean(e && typeof e === 'object' && (e as { code?: string }).code === 'unknown-channel');

export const isBridgeError = (e: unknown): e is BridgeError => Boolean(e && typeof e === 'object' && 'status' in e && 'code' in e);

export type Account = {
    id: string; name: string; email: string; status: string; roles: string[]; orgId: string; teamId: string; mustSetPassword: boolean;
};

export type UpdateStatus = {
    state: 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'error';
    version: string; /** declined: the version the person went back from; downgrade: older than this one (the site took this one back) */
    latest: { version: string; notes?: { zh?: string; en?: string } | null; size?: number; declined?: boolean; downgrade?: boolean } | null;
    required: boolean; percent: number; error: string; checkedAt: number; previous?: string | null;
    /** what went wrong, or what is being done about it, in words */
    says?: Words | null;
    /** the version whose installer ran when the app last closed, and that did not go in ('' when none) */
    missed?: string;
    /** a ready update that was asked for (or is required) waits until this ends */
    waiting?: '' | 'studio' | 'call' | 'transfer' | 'sending';
    /** the app restarts by itself at this time (ms), 0 when it does not */
    restartAt?: number;
    /** there is a newer version (latest), and this PC's turn has not come: it is given out step by step */
    held?: boolean;
    /** what is new in this version, when the site has told it */
    notes?: { zh?: string; en?: string } | null;
};

export type AppInfo = {
    transferLimit: number;
    version: string; site: string; builtIn: boolean; lang: 'zh' | 'en'; notify: boolean; startAtLogin: boolean; packaged: boolean;
    online: boolean; netWords?: Words | null; unread: number; live?: boolean; update: UpdateStatus | null; signedIn?: boolean; kept?: boolean;
    /** the app's settings could not be read at this start and began again */
    restarted?: boolean;
    last?: { screen: string; id: string }; pcName?: string; downloadDir?: string; reportErrors?: boolean;
};

export type Transfer = {
    paused?: boolean; canPause?: boolean;
    id: string; kind: 'up' | 'down'; name: string; pct: number; received: number; total: number;
    state: 'queued' | 'running' | 'retry' | 'done' | 'failed' | 'stopped'; text: string; at: number; path?: string; taskId?: string; status?: number;
    resumed?: boolean; resumes?: boolean; speed?: number; secondsLeft?: number; hint?: { zh?: string; en?: string } | null;
    /** a task's shot on its way into Studio (not a file for the Downloads folder) */
    studio?: boolean;
    package?: string; opened?: boolean; linked?: boolean; unchecked?: boolean; askSwitch?: boolean; canRetry?: boolean; current?: string; result?: { state: string; ok: boolean; text: string; good: boolean; waiting: boolean };
    /** a file for a general project's task or from a client: whose it is, which file, and the id the site keeps it under once it is there */
    into?: string; fileKey?: string; uploadId?: string;
    /** an upload that went through, but what comes after it (the upload mark in Studio) failed: text says why */
    afterFailed?: boolean;
};

export type SignInAnswer = { account?: Account; pendingToken?: string };
export type CodeStep = { verifyToken: string; sentTo: string };

// ---------- Ybtianke Studio (backend/studio/studio.js) ----------

export type Words = { zh: string; en: string };
export type StudioShot = {
    package: string; fix: boolean; status: 'new' | 'working' | 'problems' | 'ready' | 'broken'; problem: Words | null; notes: string;
    /** zip.verifying: the ZIP is still being read (its checksum not known yet): not to be sent until it is */
    check: { outcome: string; score: number | null } | null; zip: { name: string; size: number; verifying?: boolean; sha256?: string } | null;
    /** the site's checks refused this very ZIP */
    refused?: boolean;
    /** not to be used yet, and nobody has worked on it: its video, or the Blender file it is begun from, is missing */
    lacks?: 'video' | 'blend';
    /** The problem Studio shows first for the last check (its card's title), when the shot has problems */
    top: { id: string; level: 'fail' | 'warn'; title: Words | null; count: number } | null;
    /** pending: asked while Studio held the shot; Studio writes it down itself */
    handedIn: { at: string; to: string; pending?: boolean } | null;
    /** a website task's ZIP that was put on a USB stick: not handed in by that */
    copied?: { at: string; to: string } | null;
    /** desk: the review desk a leader or reviewer took it from, to fix someone else's shot themselves; '' for one's own task;
     *  returnedAt: when the return was made whose words are in the shot */
    site: { taskId: string; org: string; code: string; downloadedAt: string; desk?: '' | 'team' | 'reviewer'; returnedAt?: string } | null;
};
export type StudioState = {
    root: string; installed: boolean; blender: boolean; version: string; installing: boolean; bundled: boolean; bundledVersion: string; running: boolean;
    python: boolean; error?: Words | null;
    /** What the open Studio says of itself (its heartbeat); null when closed or an older Studio */
    live?: { busy: string | null; progress: number | null; error: Words | null; stale: boolean } | null;
};
export type StudioNow = {
    package: string | null; step: 'choose' | 'prepare' | 'work' | 'check'; checking: boolean;
    check: { outcome: string | null; score: number | null; parts: { fail: number; warn: number } | null; at: string | null } | null;
    active: boolean; at: string;
};
/** What the team leader can see (the last thing the site took), what would go next, and whether the site takes it at all */
export type NowShared = {
    now: StudioNow | null; open: boolean; signedIn: boolean;
    shared: { body: NowBody | null; missing: boolean; pending: NowBody };
};
export type NowBody = {
    taskId?: string | null; code?: string | null; step?: string; checking?: boolean; score?: number | null; outcome?: string | null;
    active?: boolean; studioOpen: boolean;
};
export type StudioList = { shots: StudioShot[]; zips: string[]; zipErrors?: Record<string, Words>; finished: string; jobs: string };
/** waiting: Studio is open, so the ZIPs added wait in its jobs folder for Studio to unpack them */
export type StudioAdded = { added: string[]; there: string[]; skipped: string[]; errors: (Words & { zip?: string; details?: string })[]; cancelled?: boolean; waiting?: boolean };
