/** Pieces of the Tasks page: its head (project bar data) and the error of a refused ZIP */
export type Head = {
    org: { id: string; name: string };
    tabs: { key: string; href: string; label: string; n: number }[];
    summary: { approved: number; total: number; review: number; totalSec: number; nextDue: string; hasTest: boolean };
};

/** The errors of a ZIP come as "summary | problem | problem" */
export function WorkError({ text }: { text: string }) {
    if (!text) return null;
    const [first, ...rest] = text.split(' | ');
    return (
        <div className="flash bad" role="alert">
            {rest.length ? <><strong>{first}</strong><ul>{rest.map((p, i) => <li key={i}>{p}</li>)}</ul></> : text}
        </div>
    );
}
