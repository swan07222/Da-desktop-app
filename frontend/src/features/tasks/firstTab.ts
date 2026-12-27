// Which list of the Tasks page is in front when nobody pressed a tab
import type { RowData } from './rowTypes';
import type { TaskTab } from './tabRequests';

type Row = Pick<RowData, 'claim'>;

/** Something in Returned this person can work on: their own, or one nobody has. Someone else's returned shots are only to look at */
export const returnedToMe = (rows: Row[] | undefined) => Boolean(rows?.some((r) => r.claim !== 'other'));

/**
 * Opened on To do: Returned comes first while something came back, and stays only when it is for this person.
 * returned: how many the tab has; rows: they, once they are here
 */
export function firstTab(tab: TaskTab, returned: number, rows?: Row[]): TaskTab {
    if (tab !== 'todo' || returned <= 0) return tab;
    return !rows || returnedToMe(rows) ? 'fix' : 'todo';
}

/**
 * Where the picked task's details are drawn: beside the lists ('side'), or in a narrow window under its row ('row'). There, with another
 * tab in front, they stay with their own row ('': its list comes first); a task named from elsewhere (a link, Studio) that no list here
 * has is shown above them ('top'). has: the task each tab's list has of it
 */
export function detailsAt({ narrow, picked, named, view, has }: {
    narrow: boolean; picked: string; named: string; view: TaskTab; has: Partial<Record<TaskTab, string>>;
}): 'side' | 'row' | 'top' | '' {
    if (!narrow) return 'side';
    if (!picked) return '';
    if (has[view] === picked) return 'row';
    return named === picked && !Object.values(has).includes(picked) ? 'top' : '';
}
