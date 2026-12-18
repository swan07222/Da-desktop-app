// Ctrl+K from any signed-in screen: find a task by its code or name (the tasks the Tasks screen has), a person (message them),
// or a chat (by its name or last message). Enter opens the first; the arrows move.
import { useEffect, useMemo, useRef, useState } from 'react';
import { post } from '../../shared/lib/api';
import { chatPath, go } from '../../app/router';
import { Ic } from '../../shared/ui/bits';
import { Modal, toast } from '../../shared/ui/overlay';
import { errorText } from '../../shared/lib/errorText';
import { usePeopleList } from '../chat/dialogs';
import { useChat } from '../chat/store';
import { allTasks } from '../tasks/taskIndex';
import { w } from '../../shared/i18n/words';

type Hit = { key: string; kind: 'task' | 'person' | 'chat'; title: string; sub: string; open: () => void };

async function messagePerson(id: string) {
    try {
        const d = await post<{ id: string }>('/chat/api/direct', JSON.stringify({ with: id }), { headers: { 'content-type': 'application/json' } });
        void go(chatPath(d.id));
    } catch (e) { toast.error(errorText(e)); }
}

function Results({ tasks, onDone }: { tasks: string; onDone: () => void }) {
    const t = w();
    const [q, setQ] = useState('');
    const [at, setAt] = useState(0);
    const { people } = usePeopleList();
    const convs = useChat((s) => s.convs);
    const box = useRef<HTMLInputElement>(null);
    useEffect(() => { box.current?.focus(); }, []);
    const hits = useMemo<Hit[]>(() => {
        const s = q.trim().toLowerCase();
        if (!s) return [];
        const has = (...xs: (string | undefined | null)[]) => xs.some((x) => String(x || '').toLowerCase().includes(s));
        const out: Hit[] = [];
        for (const r of allTasks()) {
            if (out.length >= 8) break;
            if (has(r.code, r.name, r.file) && !out.some((h) => h.key === `t:${r.id}`)) {
                out.push({ key: `t:${r.id}`, kind: 'task', title: `${r.code} · ${r.name}`, sub: r.file, open: () => void go(`${tasks}?open=${encodeURIComponent(r.id)}`) });
            }
        }
        for (const p of people?.people || []) {
            if (out.length >= 16) break;
            if (has(p.name, p.group)) out.push({ key: `p:${p.id}`, kind: 'person', title: p.name, sub: p.group, open: () => void messagePerson(p.id) });
        }
        for (const c of convs) {
            if (out.length >= 24) break;
            if (has(c.title, c.last?.text)) out.push({ key: `c:${c.id}`, kind: 'chat', title: c.title, sub: c.last?.text || '', open: () => void go(chatPath(c.id)) });
        }
        return out;
    }, [q, people, convs, tasks]);
    useEffect(() => { setAt(0); }, [q]);
    const pick = (h: Hit | undefined) => { if (!h) return; onDone(); h.open(); };
    const icon = { task: 'list', person: 'user', chat: 'chat' } as const;
    const label = { task: t.searchTasks, person: t.searchPeople, chat: t.searchChats } as const;
    return (
        <div className="dk-search-box">
            <input ref={box} type="search" value={q} placeholder={t.searchHint} aria-label={t.searchTitle} onChange={(e) => setQ(e.target.value)}
                role="combobox" aria-autocomplete="list" aria-expanded={hits.length > 0} aria-controls="dkSearchList"
                aria-activedescendant={hits[at] ? `dkSearch-${at}` : undefined}
                onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') { e.preventDefault(); setAt((n) => Math.min(hits.length - 1, n + 1)); }
                    if (e.key === 'ArrowUp') { e.preventDefault(); setAt((n) => Math.max(0, n - 1)); }
                    if (e.key === 'Enter') { e.preventDefault(); pick(hits[at]); }
                }} />
            {q.trim() && !hits.length && <p className="dk-empty">{t.searchNone}</p>}
            <ul className="dk-search-list" id="dkSearchList" role="listbox" aria-label={t.searchTitle}>
                {hits.map((h, i) => (
                    <li key={h.key} id={`dkSearch-${i}`} role="option" aria-selected={i === at}>
                        {/* the search box keeps the focus (arrows and Enter); the mouse clicks */}
                        <button type="button" tabIndex={-1} className={i === at ? 'is-on' : ''} onMouseEnter={() => setAt(i)} onClick={() => pick(h)}>
                            <Ic name={icon[h.kind]} /><b>{h.title}</b><small>{label[h.kind]}{h.sub ? ` · ${h.sub}` : ''}</small>
                        </button>
                    </li>
                ))}
            </ul>
        </div>
    );
}

export function SearchBox({ tasks }: { tasks: string }) {
    const [open, setOpen] = useState(false);
    useEffect(() => {
        const key = (e: KeyboardEvent) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen(true); }
        };
        const ask = () => setOpen(true);
        window.addEventListener('keydown', key);
        window.addEventListener('m3d:search', ask);
        return () => { window.removeEventListener('keydown', key); window.removeEventListener('m3d:search', ask); };
    }, []);
    if (!open) return null;
    return <Modal title={w().searchTitle} onClose={() => setOpen(false)}><Results tasks={tasks} onDone={() => setOpen(false)} /></Modal>;
}
