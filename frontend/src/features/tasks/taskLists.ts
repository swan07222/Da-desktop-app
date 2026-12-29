// The rows of the Tasks screen's tabs, as the site's page answers for one of them
import { call } from '../../shared/lib/bridge';
import { t } from '../../shared/i18n/i18n';
import { workPagePath } from '../../app/router';
import type { Paged, PageObject } from '../../shared/lib/types';
import type { RowData } from './rowTypes';
import { type TaskHit } from './taskIndex';
import { refused } from '../../shared/lib/errorText';
import { doubtAccount } from '../session/session';

export type Part = { rows: RowData[]; paged: Paged | null; failed: boolean; deskSearch?: TaskHit[] };

export const needSignIn = () => t('page.org-work.youAreNotSignedIn');

/** One tab's rows, with the same optional paging as the initial router request. */
export async function loadTab(href: string): Promise<Part> {
    try {
        const r = await call<{ page?: PageObject }>('site.visit', workPagePath(new URL(href, location.href)), { method: 'GET' });
        const p = r.page?.props as { rows?: RowData[]; paged?: Paged; deskSearch?: TaskHit[] } | undefined;
        // (another page in its place: the group may not be this person's any more)
        if (!p?.rows) { doubtAccount(); return { rows: [], paged: null, failed: true }; }
        return { rows: p.rows, paged: p.paged ?? null, failed: false, deskSearch: p.deskSearch };
    } catch (e) {
        if (refused(e)) doubtAccount();
        return { rows: [], paged: null, failed: true };
    }
}

export const matches = (r: RowData, q: string) => !q || [r.name, r.code, r.file, r.claimName, r.project, r.production].some((x) => String(x || '').toLowerCase().includes(q));
