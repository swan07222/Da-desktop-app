import type { ReactNode } from 'react';

/** Plain text with "# " headings and "- " lists, as written by the admins; everything else is text, so nothing in it can run */
export function MarkedText({ text }: { text: string }) {
    const out: ReactNode[] = [];
    let list: string[] = [];
    let lines: string[] = [];
    const flush = () => {
        if (lines.length) out.push(<p key={out.length}>{lines.join('\n')}</p>);
        if (list.length) out.push(<ul key={out.length}>{list.map((x, i) => <li key={`${i}:${x}`}>{x}</li>)}</ul>);
        lines = [];
        list = [];
    };
    for (const line of text.split(/\r?\n/)) {
        const head = /^#{1,3}\s+(.+)$/.exec(line);
        const item = /^\s*[-*•]\s+(.+)$/.exec(line);
        if (head) { flush(); out.push(<h3 key={out.length}>{head[1]}</h3>); }
        else if (item) { if (lines.length) flush(); list.push(item[1]); }
        else if (!line.trim()) flush();
        else { if (list.length) flush(); lines.push(line); }
    }
    flush();
    return <div className="gt-text">{out}</div>;
}
