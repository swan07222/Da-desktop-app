// The window's only way out: window.m3d (src/preload.js). Every call goes to the main process, which talks to the website.

export type Channel =
    | 'app.info' | 'app.setSite' | 'app.setLang' | 'app.setTheme' | 'app.setNotify' | 'app.setStartAtLogin' | 'app.checkUpdate' | 'app.installUpdate'
    | 'app.openExternal' | 'app.showItem' | 'app.retry'
    | 'auth.resume' | 'auth.login' | 'auth.twoFactor' | 'auth.code' | 'auth.join' | 'auth.resend' | 'auth.verify' | 'auth.me' | 'auth.logout' | 'auth.canBriefs'
    | 'chat.list' | 'chat.messages' | 'chat.send' | 'chat.sendFile' | 'chat.sendData' | 'app.alert' | 'chat.read' | 'chat.translate' | 'chat.typing' | 'chat.download' | 'chat.image'
    | 'notices.list' | 'notices.read'
    | 'work.page' | 'work.claim' | 'work.download' | 'work.upload' | 'work.toStudio' | 'work.fromStudio'
    | 'studio.state' | 'studio.list' | 'studio.add' | 'studio.open' | 'studio.drives' | 'studio.handIn' | 'studio.selftest' | 'studio.update'
    | 'studio.goBack' | 'studio.guide' | 'studio.folder' | 'studio.now' | 'studio.review'
    | 'team.now'
    | 'briefs.list' | 'briefs.get' | 'briefs.feedback' | 'briefs.sample' | 'briefs.file'
    | 'transfer.list' | 'transfer.cancel' | 'transfer.clear' | 'transfer.retry'
    | 'site.visit' | 'site.call' | 'site.download'
    | 'work.toStudioAll' | 'work.size' | 'studio.matchTasks' | 'studio.link' | 'studio.askedUpload' | 'studio.updateCheck' | 'studio.updateFromSite' | 'chat.pin'
    | 'chat.studioShot' | 'meet.available' | 'auth.logoutCheck' | 'app.setLast' | 'app.setPcName' | 'app.setReportErrors' | 'app.reportError' | 'app.goBack'
    | 'me.scores' | 'team.day' | 'team.dayCsv' | 'review.list' | 'app.setInCall';

export type EventName = 'live' | 'live-state' | 'net' | 'unread' | 'transfer' | 'update' | 'signed-out' | 'open' | 'chat-file' | 'brief-sample' | 'studio' | 'studio-now'
    | 'team-now' | 'chat-list' | 'chat-messages' | 'studio-opening' | 'chat-mention';

declare global {
    interface Window {
        m3d: {
            invoke(channel: Channel, ...args: unknown[]): Promise<unknown>;
            on(event: EventName, cb: (data: any) => void): () => void;
        };
    }
}

export type BridgeError = { status: number; code: string; message: string; retryAfter?: number };

export const call = <T = unknown>(channel: Channel, ...args: unknown[]) => window.m3d.invoke(channel, ...args) as Promise<T>;
export const on = (event: EventName, cb: (data: any) => void) => window.m3d.on(event, cb);

export const isUnknownChannel = (e: unknown) => Boolean(e && typeof e === 'object' && (e as { code?: string }).code === 'unknown-channel');

export const isBridgeError = (e: unknown): e is BridgeError => Boolean(e && typeof e === 'object' && 'status' in e && 'code' in e);

export type Account = {
    id: string; name: string; email: string; status: string; roles: string[]; orgId: string; teamId: string; mustSetPassword: boolean;
};

export type UpdateStatus = {
    state: 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'error';
    version: string; latest: { version: string; notes?: { zh?: string; en?: string } | null; size?: number } | null;
    required: boolean; percent: number; error: string; checkedAt: number; previous?: string | null;
};

export type AppInfo = {
    version: string; site: string; builtIn: boolean; lang: 'zh' | 'en'; notify: boolean; startAtLogin: boolean; packaged: boolean;
    online: boolean; unread: number; live?: boolean; update: UpdateStatus | null; signedIn?: boolean; kept?: boolean;
    last?: { screen: string; id: string }; pcName?: string; reportErrors?: boolean;
};

export type Transfer = {
    id: string; kind: 'up' | 'down'; name: string; pct: number; received: number; total: number;
    state: 'queued' | 'running' | 'retry' | 'done' | 'failed' | 'stopped'; text: string; at: number; path?: string; taskId?: string; status?: number;
    resumed?: boolean; resumes?: boolean; speed?: number; secondsLeft?: number; hint?: { zh?: string; en?: string } | null;
    package?: string; opened?: boolean; linked?: boolean; unchecked?: boolean; askSwitch?: boolean; canRetry?: boolean; current?: string; result?: { state: string; ok: boolean; text: string; good: boolean; waiting: boolean };
};

export type SignInAnswer = { account?: Account; pendingToken?: string };
export type CodeStep = { verifyToken: string; sentTo: string };

// ---------- Model3D Studio (src/main/studio/studio.js) ----------

export type Words = { zh: string; en: string };
export type StudioShot = {
    package: string; fix: boolean; status: 'new' | 'working' | 'problems' | 'ready' | 'broken'; problem: Words | null; notes: string;
    check: { outcome: string; score: number | null } | null; zip: { name: string; size: number } | null;
    /** The problem Studio shows first for the last check (its card's title), when the shot has problems */
    top: { id: string; level: 'fail' | 'warn'; title: Words | null; count: number } | null;
    handedIn: { at: string; to: string } | null;
    site: { taskId: string; org: string; code: string; downloadedAt: string } | null;
};
export type StudioState = {
    root: string; installed: boolean; version: string; installing: boolean; bundled: boolean; bundledVersion: string; running: boolean;
    python: boolean; error?: Words | null;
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
export type StudioAdded = { added: string[]; there: string[]; skipped: string[]; errors: (Words & { zip?: string; details?: string })[]; cancelled?: boolean };
