// Search, from the rail's first button or Ctrl+K on any signed-in screen: find a task by its code or name (the tasks the Tasks
// screen has), a person (message them), or a chat (by its name or last message). Enter opens the first; the arrows move. A
// person is listed once, with the chat there is with them.
import { useEffect, useMemo, useState } from 'react';
import { chatPath, go } from '../../app/router';
import { Ic } from '../../shared/ui/bits';
import { Modal, toast } from '../../shared/ui/overlay';
import { errorText } from '../../shared/lib/errorText';
import { directChat } from '../chat/directChat';
import { usePeopleList } from '../chat/people';
import { useChat } from '../chat/store';
import { filmOf } from '../tasks/rowText';
import { allTasks } from '../tasks/taskIndex';
import { account } from '../session/session';
import { w } from '../../shared/i18n/words';

type Hit = { key: string; kind: 'task' | 'person' | 'chat'; title: string; sub: string; open: () => void };

async function messagePerson(id: string) {
    try {
        void go(chatPath(await directChat(id)));
    } catch (e) { toast.error(errorText(e)); }
}

function Results({ tasks, onDone }: { tasks: string; onDone: () => void }) {
    const t = w();
    const [q, setQ] = useState('');
    const [at, setAt] = useState(0);
    const { people } = usePeopleList();
    const convs = useChat((s) => s.convs);
    const hits = useMemo<Hit[]>(() => {
        const s = q.trim().toLowerCase();
        if (!s) return [];
        const has = (...xs: (string | undefined | null)[]) => xs.some((x) => String(x || '').toLowerCase().includes(s));
        const out: Hit[] = [];
        for (const r of allTasks()) {
            if (out.length >= 8) break;
            if (has(r.code, r.name, r.file) && !out.some((h) => h.key === `t:${r.id}`)) {
                out.push({ key: `t:${r.id}`, kind: 'task', title: [r.code, filmOf(r)].filter(Boolean).join(' · '), sub: r.file, open: () => void go(`${tasks}?open=${encodeURIComponent(r.id)}`) });
            }
        }
        // the direct chats there are, by the other person
        const me = account()?.id;
        const direct = new Map(convs.filter((c) => c.type === 'direct').map((c) => [c.members.find((m) => m.id !== me)?.id || '', c.id]));
        const listed = new Set<string>();
        for (const p of people?.people || []) {
            if (out.length >= 16) break;
            if (!has(p.name, p.group)) continue;
            const chat = direct.get(p.id);
            if (chat) listed.add(chat);
            out.push({ key: `p:${p.id}`, kind: 'person', title: p.name, sub: p.group, open: () => void (chat ? go(chatPath(chat)) : messagePerson(p.id)) });
        }
        for (const c of convs) {
            if (out.length >= 24) break;
            if (!listed.has(c.id) && has(c.title, c.last?.text)) out.push({ key: `c:${c.id}`, kind: 'chat', title: c.title, sub: c.last?.text || '', open: () => void go(chatPath(c.id)) });
        }
        return out;
    }, [q, people, convs, tasks]);
    useEffect(() => { setAt(0); }, [q]);
    // the arrows may lead below what is in view
    useEffect(() => { document.getElementById(`dkSearch-${at}`)?.scrollIntoView({ block: 'nearest' }); }, [at]);
    const pick = (h: Hit | undefined) => { if (!h) return; onDone(); h.open(); };
    const icon = { task: 'list', person: 'user', chat: 'chat' } as const;
    const label = { task: t.searchTasks, person: t.searchPeople, chat: t.searchChats } as const;
    return (
        <div className="dk-search-box">
            <input type="search" data-autofocus value={q} placeholder={t.searchHint} aria-label={t.searchTitle} onChange={(e) => setQ(e.target.value)}
                role="combobox" aria-autocomplete="list" aria-expanded={hits.length > 0} aria-controls="dkSearchList"
                aria-activedescendant={hits[at] ? `dkSearch-${at}` : undefined}
                onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') { e.preventDefault(); setAt((n) => Math.min(hits.length - 1, n + 1)); }
                    if (e.key === 'ArrowUp') { e.preventDefault(); setAt((n) => Math.max(0, n - 1)); }
                    if (e.key === 'Enter') { e.preventDefault(); pick(hits[at]); }
                }} />
            {q.trim() && !hits.length && <p className="dk-empty" role="status">{t.searchNone}</p>}
            {/* the search box keeps the focus (arrows and Enter, read out from there); the mouse clicks */}
            <div className="dk-search-list" id="dkSearchList" role="listbox" aria-label={t.searchTitle}>
                {hits.map((h, i) => (
                    // biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/useFocusableInteractive: the keys are the search box's (aria-activedescendant)
                    <div key={h.key} id={`dkSearch-${i}`} role="option" aria-selected={i === at} className="dk-search-hit" onClick={() => pick(h)}
                        // (only a mouse that moves: the list also opens under one that rests, and Enter takes the first hit then)
                        onMouseMove={(e) => { if (e.movementX || e.movementY) setAt(i); }}>
                        <Ic name={icon[h.kind]} /><b>{h.title}</b><small>{label[h.kind]}{h.sub ? ` · ${h.sub}` : ''}</small>
                    </div>
                ))}
            </div>
        </div>
    );
}

/** Open it from somewhere else than the keyboard */
export const askSearch = () => { window.dispatchEvent(new Event('m3d:search')); };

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
