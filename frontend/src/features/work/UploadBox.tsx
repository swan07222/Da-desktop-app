import { useState } from 'react';
import { fmtBytes } from '../../shared/lib/format';
import { t } from '../../shared/i18n/i18n';
import { cx, Ic } from '../../shared/ui/bits';
import { addFiles, removeFile, retryFile, type Rules, type Sent } from './uploads';

const stateText = (s: Sent) => (s.state === 'done' ? t('work.upload.arrived') : s.text || `${s.pct}%`);

/** Pick or drop files, and the list of those on the way */
export function UploadBox({ into, sent, rules = {}, multiple = true }: { into: string; sent: Sent[]; rules?: Rules; multiple?: boolean }) {
    const [over, setOver] = useState(false);
    const take = (list: FileList | null) => void addFiles(into, [...(list || [])].slice(0, multiple ? undefined : 1), rules);
    return (
        <div className="wo-up">
            {/* biome-ignore lint/a11y/noStaticElementInteractions: dropping is a shortcut; the button inside does the same with the keyboard */}
            <div className={cx('wo-drop', over && 'is-over')} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
                onDrop={(e) => { e.preventDefault(); setOver(false); take(e.dataTransfer.files); }}>
                <label className="btn wo-pick"><input type="file" multiple={multiple} accept={rules.types?.length ? rules.types.map((x) => `.${x}`).join(',') : undefined} onChange={(e) => { take(e.currentTarget.files); e.currentTarget.value = ''; }} /><Ic name="upload" />{t('work.upload.choose')}</label>
                <span>{t('work.upload.drop')}</span>
            </div>
            {/* said once per file, not at every percent */}
            <p className="sr-only" role="status">{sent.filter((s) => s.state !== 'sending').map((s) => `${s.name}: ${s.state === 'waiting' ? t('work.upload.lost') : stateText(s)}`).join('. ')}</p>
            {sent.length > 0 && (
                <ul className="wo-sent">
                    {sent.map((s) => (
                        <li key={s.key} className={`is-${s.state}`}>
                            <span className="wo-sent-name">{s.name}</span>{s.size > 0 && <small>{fmtBytes(s.size)}</small>}
                            <span className="wo-sent-state">{stateText(s)}</span>
                            {s.state === 'failed' && <button type="button" className="btn btn-small" onClick={() => retryFile(s)} aria-label={t('work.upload.retryOne', { name: s.name })}>{t('work.upload.retry')}</button>}
                            <button type="button" className="btn btn-small" onClick={() => removeFile(s)} aria-label={t('work.upload.removeOne', { name: s.name })}>{t('work.upload.remove')}</button>
                            <progress max={100} value={s.pct} aria-label={s.name} />
                        </li>
                    ))}
                </ul>
            )}
            {sent.some((s) => s.state === 'sending' || s.state === 'waiting') && <p className="wo-keep">{t('desk.work.keepsGoing')}</p>}
        </div>
    );
}
