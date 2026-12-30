// The tasks the Tasks screen last loaded, by section, for "Link my offline shots" (names that match), and the Tasks dot in the
// rail (something changed in my tasks while I was on another screen).
import { createStore, useStore } from '../../shared/lib/store';
import type { RowData } from './rowTypes';

export type TaskHit = Pick<RowData, 'id' | 'code' | 'name' | 'file'>;
type Index = { org: string; rows: Record<string, TaskHit[]> };
export const taskIndex = createStore<Index>({ org: '', rows: {} });
export const putTasks = (org: string, section: string, rows: TaskHit[]) => {
    const cur = taskIndex.get();
    taskIndex.set({ org, rows: { ...(cur.org === org ? cur.rows : {}), [section]: rows } });
};

/** A change in my tasks while another screen was open (live 'work'), or a returned shot: the rail's dot */
export const tasksDot = createStore(false);
export const useTasksDot = () => useStore(tasksDot);
