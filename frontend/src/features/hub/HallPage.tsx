// Projects (项目大厅): the list, one post with its attachments and answers, and the client's form to post or edit one.
import { useState, type FormEvent } from 'react';
import { go } from '../../app/router';
import { startDownload } from '../../shared/lib/downloads';
import { fmtBytes, fmtTime } from '../../shared/lib/format';
import { confirm, toast } from '../../shared/ui/overlay';
import { cx, Ic } from '../../shared/ui/bits';
import { directChat } from '../chat/directChat';
import { errorText } from '../../shared/lib/errorText';
import { useLoad, act, type Done, type PostDetail, type PostRow } from './api';
import { Card, Page } from './Page';
import { hw } from './words';

const enc = encodeURIComponent;
export const KINDS = ['3d', 'miniprogram', 'other'];
const state = (p: { status: string; expired: boolean }) => (p.status !== 'open' ? hw().closed : p.expired ? hw().expired : hw().open);

/** sub: '' the list, 'new', '<id>' or '<id>/edit' */
export function HallPage({ sub = '' }: { sub?: string }) {
    if (sub === 'new') return <PostForm post={null} />;
    if (!sub) return <List />;
    const [id, edit] = sub.split('/');
    return <Post id={id} edit={edit === 'edit'} />;
}

function List() {
    const t = hw();
    const list = useLoad<{ canPost: boolean; posts: PostRow[] }>('/api/v1/hall');
    const d = list.data;
    return (
        <Page title={t.projects} loading={!d} error={list.error} retry={() => void list.reload()}
            actions={d?.canPost ? <button type="button" className="btn btn-primary" onClick={() => void go('/desk/hall/new')}><Ic name="plus" />{t.post}</button> : undefined}>
            {d && !d.posts.length && <p className="dk-empty">{t.noPosts}</p>}
            <div className="br-list">
                {d?.posts.map((p) => (
                    <article className="br-card" key={p.id}>
                        <div className="br-head">
                            <h2 className="br-title"><button type="button" className="dk-link" onClick={() => void go(`/desk/hall/${p.id}`)}>{p.title}</button></h2>
                            <span className={cx('br-pill', p.status === 'open' && !p.expired ? 'is-open' : 'is-closed')}>{state(p)}</span>
                            <span className="br-pill">{t.kind[p.kind] || p.kind}</span>
                            {p.myAnswer && <span className="br-pill is-selected">{t[p.myAnswer as 'can' | 'question' | 'no']}</span>}
                        </div>
                        <p className="br-meta">
                            <span>{t.replyBy(p.replyBy)}</span>
                            {p.budget && <span>{t.budget} {p.budget}</span>}
                            {p.files ? <span>{t.files} {p.files}</span> : null}
                            {p.answers && <span>{t.counts(p.answers.can, p.answers.question, p.answers.no)}</span>}
                            {p.poster && <span>{t.postedBy(p.poster, p.client || '')}</span>}
                        </p>
                        <p className="br-note">{p.excerpt}</p>
                    </article>
                ))}
            </div>
        </Page>
    );
}

function Post({ id, edit }: { id: string; edit: boolean }) {
    const t = hw();
    const found = useLoad<{ post: PostDetail }>(`/api/v1/hall/${enc(id)}`);
    const [shown, setShown] = useState<PostDetail | null>(null);
    const [question, setQuestion] = useState('');
    const [asking, setAsking] = useState(false);
    const [busy, setBusy] = useState(false);
    const p = shown ?? found.data?.post ?? null;
    if (p && edit && p.canEdit) return <PostForm post={p} />;
    const url = `/api/v1/hall/${enc(id)}`;
    // refused: the post is not as shown any more (closed, past its date); what an earlier answer brought is dropped too
    const reread = () => { setShown(null); void found.reload(); };
    const answer = async (value: string) => {
        setBusy(true);
        const r = await act<Done & { post: PostDetail }>(`${url}/answer`, { answer: value, note: value === 'question' ? question.trim() : '' });
        setBusy(false);
        if (r) { setShown(r.post); setAsking(false); } else reread();
    };
    const close = async () => {
        if (!(await confirm(t.closeQ, { ok: t.closePost }))) return;
        const r = await act<Done & { post: PostDetail }>(`${url}/close`);
        if (r) setShown(r.post); else reread();
    };
    const remove = async () => {
        if (!(await confirm(t.deleteQ, { ok: t.deletePost, danger: true }))) return;
        if (await act(`${url}/delete`)) void go('/desk/hall');
    };
    const chat = (who: string) => void directChat(who).then((c) => go(`/chat/c/${c}`), (e) => toast.error(errorText(e)));
    return (
        <Page title={p?.title || t.projects} loading={!p} error={found.error} retry={() => void found.reload()}
            actions={<>
                <button type="button" className="btn" onClick={() => void go('/desk/hall')}><Ic name="arrow-left" />{t.allProjects}</button>
                {p?.canEdit && <button type="button" className="btn" onClick={() => void go(`/desk/hall/${p.id}/edit`)}><Ic name="pencil" />{t.editPost}</button>}
                {p?.canClose && <button type="button" className="btn" onClick={() => void close()}>{t.closePost}</button>}
                {p?.canDelete && <button type="button" className="btn btn-danger" onClick={() => void remove()}>{t.deletePost}</button>}
            </>}>
            {p && <>
                <Card title={<>{t.kind[p.kind] || p.kind} <span className="br-pill">{state(p)}</span></>}>
                    <p className="br-meta"><span>{t.replyBy(p.replyBy)}</span>{p.budget && <span>{t.budget} {p.budget}</span>}{p.poster && <span>{t.postedBy(p.poster, p.client || '')}</span>}</p>
                    <p className="hb-pre">{p.requirements ?? p.excerpt}</p>
                    {!p.full && <p className="dk-note">{t.summaryOnly}</p>}
                    {p.files && p.files.length > 0 && (
                        <ul className="hb-rows">
                            {p.files.map((f) => (
                                <li key={f.id}>
                                    <span><b>{f.name}</b><small>{fmtBytes(f.size)}</small></span>
                                    <button type="button" className="btn btn-small" onClick={() => startDownload(f.url, f.name)}><Ic name="download" />{f.name}</button>
                                </li>
                            ))}
                        </ul>
                    )}
                </Card>
                {p.canAnswer && (
                    <Card title={t.answerTitle}>
                        <div className="dk-actions">
                            {(['can', 'question', 'no'] as const).map((v) => (
                                <button key={v} type="button" className={cx('btn', p.myAnswer?.answer === v && 'btn-primary')} aria-pressed={p.myAnswer?.answer === v} disabled={busy}
                                    onClick={() => (v === 'question' ? (setQuestion(p.myAnswer?.note || ''), setAsking(true)) : void answer(v))}>{t[v]}</button>
                            ))}
                        </div>
                        {asking && (
                            <form className="hb-fields" onSubmit={(e) => { e.preventDefault(); void answer('question'); }}>
                                <textarea value={question} maxLength={500} rows={3} placeholder={t.yourQuestion} aria-label={t.yourQuestion} onChange={(e) => setQuestion(e.target.value)} />
                                <button type="submit" className="btn btn-primary" disabled={busy}>{t.send}</button>
                            </form>
                        )}
                    </Card>
                )}
                {p.answers && (
                    <Card title={t.answers}>
                        {!p.answers.length && <p className="dk-empty">{t.noAnswers}</p>}
                        <ul className="hb-rows">
                            {p.answers.map((a, i) => (
                                <li key={`${a.name}${i}`}>
                                    <span><b>{a.name}</b> · {t[a.answer as 'can' | 'question' | 'no']}<small>{fmtTime(a.at)}{a.note && ` · ${a.note}`}</small></span>
                                    {a.chatWith && <button type="button" className="btn btn-small" onClick={() => chat(a.chatWith)}><Ic name="chat" />{t.chat}</button>}
                                </li>
                            ))}
                        </ul>
                    </Card>
                )}
            </>}
        </Page>
    );
}

export function postBody(fields: Record<string, string>, files: File[], remove: string[]) {
    const body = new FormData();
    for (const [k, v] of Object.entries(fields)) body.append(k, v);
    for (const id of remove) body.append('remove', id);
    for (const f of files) body.append('files', f, f.name);
    return body;
}

function PostForm({ post }: { post: PostDetail | null }) {
    const t = hw();
    const [f, setF] = useState({ title: post?.title || '', kind: post?.kind || '3d', requirements: post?.requirements || '', replyBy: post?.replyBy || '', budget: post?.budget || '' });
    const [files, setFiles] = useState<File[]>([]);
    const [remove, setRemove] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);
    const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
    const submit = async (e: FormEvent) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        const r = await act<Done & { post: PostDetail }>(post ? `/api/v1/hall/${enc(post.id)}` : '/api/v1/hall', postBody(f, files, remove));
        setBusy(false);
        if (r) void go(`/desk/hall/${r.post.id}`);
    };
    return (
        <Page title={post ? t.editPost : t.post} actions={<button type="button" className="btn" onClick={() => void go(post ? `/desk/hall/${post.id}` : '/desk/hall')}><Ic name="arrow-left" />{t.back}</button>}>
            <form className="dk-card hb-form" onSubmit={(e) => void submit(e)}>
                <label>{t.title}<input type="text" required maxLength={120} value={f.title} onChange={set('title')} /></label>
                <label>{t.kindLabel}<select value={f.kind} onChange={set('kind')}>{KINDS.map((k) => <option key={k} value={k}>{t.kind[k]}</option>)}</select></label>
                <label>{t.requirements}<textarea required rows={8} maxLength={10000} value={f.requirements} onChange={set('requirements')} /></label>
                <label>{t.deadline}<input type="date" required value={f.replyBy} onChange={set('replyBy')} /></label>
                <label>{t.budgetOpt}<input type="text" maxLength={100} value={f.budget} onChange={set('budget')} /></label>
                {post?.files && post.files.length > 0 && (
                    <ul className="hb-rows">
                        {post.files.map((x) => (
                            <li key={x.id}>
                                <span><b>{x.name}</b></span>
                                <label className="hb-check"><input type="checkbox" checked={remove.includes(x.id)} onChange={() => setRemove((r) => (r.includes(x.id) ? r.filter((y) => y !== x.id) : [...r, x.id]))} />{t.removeFile}</label>
                            </li>
                        ))}
                    </ul>
                )}
                <label>{t.addFiles}<input type="file" multiple onChange={(e) => setFiles([...(e.target.files || [])])} /></label>
                <div className="dk-actions"><button type="submit" className="btn btn-primary" disabled={busy}>{busy ? t.sending : post ? t.save : t.post}</button></div>
            </form>
        </Page>
    );
}
