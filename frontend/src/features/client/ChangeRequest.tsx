import { useEffect, useRef, useState, type RefObject } from 'react';
import { t } from '../../shared/i18n/i18n';
import type { PageObject } from '../../shared/lib/types';
import { Form, Submit } from '../../shared/ui/form';
import type { Feedback, Project, Remark, Shot } from './types';

const MAX_REMARKS = 100; // the site's limit

/** The site's rule for the time, checked before a remark joins the list: there it would be refused much later */
export const timeOk = (seconds: string, shot?: Pick<Shot, 'duration'>) => !seconds || Boolean(shot && /^\d{1,6}(\.\d{1,3})?$/.test(seconds) && !(shot.duration && Number(seconds) > shot.duration));

/**
 * What should change in a delivery: remarks (each on a shot and a moment, or on the whole of it) collected in a list and sent in one
 * go. now: the remark being written, its note in the text field (note)
 */
export function ChangeRequest({ p, feedback, now, setNow, note, after, remarks, setRemarks }: {
    p: Project; feedback: Feedback | null; now: { shotId: string; seconds: string }; setNow: (d: { shotId: string; seconds: string }) => void; note: RefObject<HTMLTextAreaElement | null>;
    after: (page: PageObject | null) => void; remarks: Remark[]; setRemarks: (v: Remark[]) => void;
}) {
    const released = p.shots.filter((s) => s.released);
    const shot = released.find((s) => s.id === now.shotId);
    const bad = feedback?.field;
    const [timeWrong, setTimeWrong] = useState(false);
    const badTime = bad === 'time' || timeWrong;
    const box = useRef<HTMLDivElement>(null);
    const typed = (): Remark => ({ ...now, seconds: now.seconds.trim(), note: note.current?.value.trim() || '' });
    const codeOf = (id: string) => p.shots.find((s) => s.id === id)?.code || t('delivery.ClientProject.wholeDelivery');
    function add() {
        const r = typed();
        const ok = timeOk(r.seconds, shot);
        setTimeWrong(!ok);
        if (!ok) return;
        if (!r.note) { note.current?.focus(); return; }
        setRemarks([...remarks, r]);
        note.current!.value = '';
        setNow({ shotId: '', seconds: '' });
    }
    /** What is sent: the list, and what is still in the fields */
    function collect(data: FormData) {
        if (!remarks.length) return;
        const last = typed();
        data.set('remarks', JSON.stringify(last.note ? [...remarks, last] : remarks));
    }
    useEffect(() => { if (feedback) box.current?.querySelector<HTMLElement>('[aria-invalid]')?.focus(); }, [feedback]);
    return (
        <div ref={box}>
            <Form className="cl-decide" action={`/client/projects/${encodeURIComponent(p.id)}/decision`} keep after={after} before={collect}>
                <input type="hidden" name="deliveryVersion" value={p.delivery!.version} />
                {remarks.length > 0 && (
                    <ol className="cl-remarks" aria-label={t('delivery.ClientProject.collected')}>
                        {remarks.map((r, i) => (
                            // biome-ignore lint/suspicious/noArrayIndexKey: two remarks may be the same words
                            <li key={`${i}${r.note}`}>
                                <span><b>{codeOf(r.shotId)}{r.seconds && ` @ ${r.seconds}s`}</b> {r.note}</span>
                                <button type="button" className="btn btn-small" aria-label={`${t('delivery.ClientProject.removeRemark')} ${i + 1}`} onClick={() => setRemarks(remarks.filter((_, n) => n !== i))}>{t('delivery.ClientProject.removeRemark')}</button>
                            </li>
                        ))}
                    </ol>
                )}
                {released.length > 0 && (
                    <>
                        <label>{t('delivery.ClientProject.shotOptional')}
                            <select name="shotId" value={now.shotId} onChange={(e) => setNow({ ...now, shotId: e.target.value })} aria-invalid={bad === 'shot' || undefined} aria-describedby={bad === 'shot' ? 'cl-shot-error' : undefined}>
                                <option value="">{t('delivery.ClientProject.wholeDelivery')}</option>
                                {released.map((s) => <option key={s.id} value={s.id}>{s.code} · {s.file}</option>)}
                            </select>
                        </label>
                        {bad === 'shot' && <p id="cl-shot-error" className="flash bad" role="alert">{t('delivery.ClientProject.chooseAShotFromThis2')}</p>}
                        <label>{t('delivery.ClientProject.timeInShotSecondsOptional')}
                            <input name="seconds" inputMode="decimal" maxLength={12} value={now.seconds} onChange={(e) => setNow({ ...now, seconds: e.target.value })} aria-invalid={badTime || undefined} aria-describedby="cl-time-range" />
                        </label>
                        <p className="br-help" id="cl-time-range">{!shot ? t('delivery.ClientProject.chooseAShotBeforeEntering')
                            : shot.duration ? t('delivery.ClientProject.validRange0ToSeconds', { duration: shot.duration }) : t('delivery.ClientProject.enterATimeWithinThe')}</p>
                        {badTime && <p className="flash bad" role="alert">{t('delivery.ClientProject.enterATimeWithinThe2')}</p>}
                    </>
                )}
                <label>{t('delivery.ClientProject.whatShouldChange')}
                    <textarea ref={note} name="note" rows={3} maxLength={1000} required={!remarks.length} defaultValue={feedback?.note} aria-invalid={bad === 'note' || undefined} aria-describedby={bad === 'note' ? 'cl-note-error' : undefined} />
                </label>
                {bad === 'note' && <p id="cl-note-error" className="flash bad" role="alert">{t('delivery.ClientProject.describeWhatNeedsToChange')}</p>}
                <div className="dk-actions">
                    <Submit className="btn btn-primary" name="status" value="changes">{remarks.length ? t('delivery.ClientProject.sendAll', { n: remarks.length }) : t('delivery.ClientProject.sendChangeRequest')}</Submit>
                    <button type="button" className="btn" disabled={remarks.length >= MAX_REMARKS - 1} onClick={add}>{t('delivery.ClientProject.addRemark')}</button>
                </div>
                <p className="br-help">{t('delivery.ClientProject.addRemarkHint')}</p>
            </Form>
        </div>
    );
}
