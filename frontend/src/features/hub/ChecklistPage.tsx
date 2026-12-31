// A newcomer's first steps: the site's checklist (each step opens after the one before), each with the way to do it. Teams,
// trials, the guide and tasks open in the app; the rest of the website in the browser.
import { go, isAppPage, openOutside } from '../../app/router';
import { startDownload } from '../../shared/lib/downloads';
import { cx, Ic } from '../../shared/ui/bits';
import { useEffect } from 'react';
import { account, worksInGroup } from '../session/session';
import { useLoad, waiting, type Checklist, type Step } from './api';
import { Card, Page } from './Page';
import { hw } from './words';

/** Where a step's action leads in the app */
export function stepTarget(s: Pick<Step, 'key' | 'href'>, inGroup: boolean): { kind: 'app' | 'file' | 'site'; to: string } {
    if (s.key === 'team') return { kind: 'app', to: '/desk/teams' };
    if (s.key.startsWith('trial')) return { kind: 'app', to: '/desk/trials' };
    if (s.href === '/work/tasker-kit.zip') return { kind: 'file', to: s.href };
    const path = s.href.split(/[?#]/)[0];
    // a work group's tasks: the app's screen for who works online; else the website
    if (/^\/(?!work$)[^/]+\/work$/.test(path) && !inGroup) return { kind: 'site', to: s.href };
    return isAppPage(path) ? { kind: 'app', to: s.href } : { kind: 'site', to: s.href };
}

export function ChecklistPage() {
    const t = hw();
    const list = useLoad<Checklist>('/api/v1/onboarding');
    const d = list.data;
    // the rail keeps the item only while there are steps
    useEffect(() => { if (d) waiting.patch({ steps: d.show }); }, [d]);
    const open = (s: Step) => {
        const to = stepTarget(s, worksInGroup(account()));
        if (to.kind === 'app') void go(to.to); else if (to.kind === 'file') startDownload(to.to); else openOutside(to.to);
    };
    return (
        <Page title={d?.title || t.start} loading={!d} error={list.error} retry={() => void list.reload()}
            actions={d?.show && d.tutorials ? <button type="button" className="btn" onClick={() => openOutside('/tutorials')}><Ic name="video" />{d.tutorials}</button> : undefined}>
            {d && !d.show && <p className="dk-empty">{d.complete ? t.stepsDone : t.notNewcomer}</p>}
            {d?.show && (
                <Card title={d.progress}>
                    <ol className="hb-steps">
                        {d.steps.map((s) => (
                            <li key={s.key} className={cx('hb-step', `is-${s.state}`)} aria-current={s.state === 'current' ? 'step' : undefined}>
                                <b>{s.title}</b> <span className="br-pill">{s.stateLabel}</span>
                                <p>{s.body}</p>
                                {s.note && <p className="dk-note">{s.note}</p>}
                                {s.state !== 'locked' && (
                                    <p className="dk-actions">
                                        {s.state === 'current' && <button type="button" className="btn btn-small btn-primary" onClick={() => open(s)}>{s.action}</button>}
                                        {s.guide && <button type="button" className="btn btn-small" onClick={() => openOutside(s.guide)}>{s.guideLabel}</button>}
                                    </p>
                                )}
                            </li>
                        ))}
                    </ol>
                </Card>
            )}
        </Page>
    );
}
