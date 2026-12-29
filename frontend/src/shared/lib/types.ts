import type { Lang } from '../i18n/i18n';

export type Person = { id: string; name: string; initials: string; photo: string };
type NavItem = {
    key: string; href: string; name: string; icon: string; badge: number | string; hot: boolean; on: boolean;
    /** heading shown above the first item of each section (Admin: Work, People, System; a project: Manage work, My work) */
    section?: string;
    /** what the badge means, for the tooltip (e.g. "Access review is due") */
    hint?: string;
};
/** A project in a project group's picker */
type NavProject = { id: string; name: string; href: string; on: boolean; /** my open tasks there */ badge?: number | null };
export type NavGroup = {
    key: string; name: string; icon: string; href: string; low: boolean; items: NavItem[];
    /** 选过作业组以后在项目页面里也保持选中 */
    on?: boolean;
    /** short text shown instead of the icon (a project's or work group's initials), so collapsed groups look different */
    mark?: string;
    /** the current project's group: every project the person can switch to (the current one has on) */
    projects?: NavProject[];
};
type Me = Person & { email: string; about: string; active: boolean; roles: string[]; staff: boolean; tasker: boolean; admin: boolean };

export type ViewKey = 'admin' | 'review' | 'leader' | 'tasker' | 'client';
/** A role one can switch to; n: what waits there (0 for the one shown) */
export type ViewChoice = { key: ViewKey; name: string; on: boolean; n: number };

/** What every page gets (backend/src/app/web/react-pages.js). */
export type Shared = {
    lang: Lang;
    path: string;
    testSite: boolean;
    /** admins only: the virus scanner is off or not reachable (uploads go through unscanned) */
    scanner?: '' | 'off' | 'down';
    me: Me | null;
    nav: NavGroup[];
    /** only for a person with two or more roles to switch between */
    views?: ViewChoice[];
    navGroup: string;
    navHit: boolean;
    /** 作业者只有一个工作区时也用两层菜单（第一层工作区、第二层它的页面） */
    navMulti?: boolean;
    /** 当前选中的项目（productions）：侧栏的项目与工作组页面同时有效 */
    production?: string;
    chatUnread: number;
    /** the site's rules now: feePct is the review fee, in percent (an older site does not say) */
    site?: { feePct?: number };
};
export type PageObject = {
    page: string;
    title: string;
    css: string[];
    bodyClass: string;
    props: Record<string, unknown>;
    shared: Shared;
    url: string;
    v: string;
    /** each style sheet's address (base and css): built with a hash, or the source with ?v= (backend react-pages.js sheetFiles) */
    sheets?: Record<string, string>;
};
/** Paged lists (backend core/lib/paging.js) */
export type Paged = { page: number; pages: number; from: number; to: number; total: number };
