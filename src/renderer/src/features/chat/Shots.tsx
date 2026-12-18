import { t } from '../../shared/i18n/i18n';
import { cx, Ic } from '../../shared/ui/bits';
import type { Shot } from './store';

/** Links leave the small chat window in the corner (an iframe) for the whole page */
export const TOP = window.top !== window ? '_top' : undefined;

/** A shot inside a message: thumbnail, project · code, status, open */
export function ShotCard({ s }: { s: Shot }) {
    return (
        <a className="ch-shot" href={s.url} target={TOP} title={t('chat.Shots.openShot', { code: s.code })}>
            <span className="ch-shot-thumb">{s.thumbnail ? <img src={s.thumbnail} alt="" loading="lazy" /> : <Ic name="cube" />}</span>
            <span className="ch-shot-text">
                <b>{s.code}</b>
                <small>{s.projectTitle}</small>
                <span className={cx('ch-shot-status', `is-${s.status}`)}>{s.label}</span>
            </span>
            <span className="ch-shot-open" aria-hidden="true">↗</span>
        </a>
    );
}

/** A shot code in the text of a message */
export function ShotChip({ s }: { s: Shot }) {
    return (
        <a className={cx('ch-shot-chip', `is-${s.status}`)} href={s.url} target={TOP} title={`${s.projectTitle} · ${s.code} · ${s.label}`}>
            <i aria-hidden="true" />{s.code}
        </a>
    );
}
