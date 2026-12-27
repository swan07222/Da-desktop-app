/** The head of the Tasks page: the group, its tabs and how far its shots are */
export type Head = {
    org: { id: string; name: string };
    tabs: { key: string; href: string; label: string; n: number }[];
    summary: { approved: number; total: number; review: number; totalSec: number; nextDue: string; hasTest: boolean };
};
