// Review: uploaded shots waiting for review, for team leaders, reviewers and admins (the main process's review.list: the
// site's /reviewer and /team/review desks as data, one list). allowed: null until asked; false hides the rail item.
import { call } from '../../shared/lib/bridge';
import { createStore, useStore } from '../../shared/lib/store';
import { errorText } from '../../shared/lib/errorText';

export type ReviewItem = {
    taskId: string; code: string; name: string; project: string; worker: string; org: string; state: string; revision: number;
    at: string; desk: 'reviewer' | 'team'; file: boolean; canReview: boolean; busyBy: string; url: string;
};
export type ReviewStatus = 'pending' | 'approved' | 'rejected' | 'all';
type State = { allowed: boolean | null; status: ReviewStatus; items: ReviewItem[]; error: string; loadedAt: number };
export const reviewList = createStore<State>({ allowed: null, status: 'pending', items: [], error: '', loadedAt: 0 });
export const useReviewList = () => useStore(reviewList);
export const useCanReview = () => useStore(reviewList, (s) => Boolean(s.allowed));

let asking: Promise<boolean> | null = null;
/** May this account review (a desk lets it in)? Asked once per sign-in */
export function canReview(): Promise<boolean> {
    if (reviewList.get().allowed !== null) return Promise.resolve(Boolean(reviewList.get().allowed));
    asking ??= loadReview().then(() => Boolean(reviewList.get().allowed)).finally(() => { asking = null; });
    return asking;
}

let reviewAsk = 0;
export async function loadReview(status: ReviewStatus = reviewList.get().status) {
    // only the newest question counts: a slow answer for another tab must not replace the list now shown
    const mine = (reviewAsk += 1);
    try {
        const r = await call<{ allowed: boolean; items: ReviewItem[] }>('review.list', status);
        if (mine !== reviewAsk) return;
        reviewList.set({ allowed: Boolean(r?.allowed), status, items: r?.items || [], error: '', loadedAt: Date.now() });
    } catch (e) {
        if (mine !== reviewAsk) return;
        // another tab that did not load: not the old tab's rows under the new tab's name
        const was = reviewList.get();
        reviewList.set({ ...was, status, items: was.status === status ? was.items : [], error: errorText(e) });
    }
}

export const forgetReview = () => { reviewAsk += 1; reviewList.set({ allowed: null, status: 'pending', items: [], error: '', loadedAt: 0 }); };
