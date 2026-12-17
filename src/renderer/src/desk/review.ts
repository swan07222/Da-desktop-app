// Review: uploaded shots waiting for review, for team leaders, reviewers and admins (the main process's review.list: the
// site's /reviewer and /team/review desks as data, one list). allowed: null until asked; false hides the rail item.
import { call } from '../bridge';
import { createStore, useStore } from '../core/store';
import { errorText } from './errorText';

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

export async function loadReview(status: ReviewStatus = reviewList.get().status) {
    try {
        const r = await call<{ allowed: boolean; items: ReviewItem[] }>('review.list', status);
        reviewList.set({ allowed: Boolean(r?.allowed), status, items: r?.items || [], error: '', loadedAt: Date.now() });
    } catch (e) {
        reviewList.set({ ...reviewList.get(), status, error: errorText(e) });
    }
}

export const forgetReview = () => reviewList.set({ allowed: null, status: 'pending', items: [], error: '', loadedAt: 0 });
