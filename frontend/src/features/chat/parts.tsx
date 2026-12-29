import type { ReactNode } from 'react';
import { fmtAgo } from '../../shared/lib/format';
import { getLang, t } from '../../shared/i18n/i18n';
import { Avatar, cx, Ic } from '../../shared/ui/bits';
import type { Conv } from './store';

// A neutral colour per person, always the same
const TONES = ['#3a3d45', '#5b4a3f', '#3f5249', '#4a4560', '#5a4a52', '#40505e'];
function tone(id: string) {
    let h = 0;
    for (let i = 0; i < id.length; i += 1) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    return TONES[h % TONES.length];
}
export function Face({ id, initials, photo, className = 'ch-av', online }: { id: string; initials: string; photo: string; className?: string; online?: boolean }) {
    const face = <Avatar person={{ initials, photo }} className={className} style={{ backgroundColor: tone(id), color: '#fff' }} />;
    if (online === undefined) return face;
    return <span className={cx('ch-av-wrap', online && 'is-online')}>{face}{online && <i className="ch-dot" title={t('chat.parts.online')} />}</span>;
}
/** A project channel: the project mark instead of a face */
export const ProjectFace = ({ className = 'ch-av' }: { className?: string }) => <span className={`${className} ch-av-project`} aria-hidden="true"><Ic name="folder" /></span>;

/** "Online" / "Last seen 2 h ago" / '' when unknown */
export function presence(online?: boolean, lastSeen?: string | null) {
    if (online) return t('chat.parts.online');
    if (!lastSeen) return '';
    const ago = fmtAgo(lastSeen);
    return t('chat.parts.lastSeen', { when: ago || dayLabel(new Date(lastSeen)) });
}

export const peerOf = (c: Conv, me: string) => c.members.find((m) => m.id !== me)?.id || '';

export function Typing() {
    return <span className="ch-typing">{t('chat.parts.typing')}<span className="ch-dots" aria-hidden="true"><i /><i /><i /></span></span>;
}

// ---------- times in Beijing time, like the rest of the site (core/format.ts), whatever the reader's own time zone
const TZ = 'Asia/Shanghai';
const formats = new Map<string, Intl.DateTimeFormat>();
function format(kind: 'time' | 'day') {
    const key = kind + getLang();
    let f = formats.get(key);
    if (!f) formats.set(key, f = new Intl.DateTimeFormat(getLang() === 'en' ? 'en-US' : 'zh-CN', kind === 'time' ? { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false } : { timeZone: TZ, month: 'short', day: 'numeric', weekday: 'short' }));
    return f;
}
/** The Beijing calendar day of a moment (UTC+8, no daylight saving) */
export const dayKey = (d: Date) => new Date(d.getTime() + 8 * 3600e3).toISOString().slice(0, 10);
export const clock = (d: Date) => format('time').format(d);
export function dayLabel(d: Date) {
    const now = new Date();
    if (dayKey(d) === dayKey(now)) return t('chat.parts.today');
    if (dayKey(d) === dayKey(new Date(now.getTime() - 86400000))) return t('chat.parts.yesterday');
    return format('day').format(d);
}
export function shortTime(iso: string) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return dayKey(d) === dayKey(new Date()) ? clock(d) : dayLabel(d);
}

/** What went wrong, said in a dialog or the box ('' says nothing) */
export const Notice = ({ text }: { text: string }) => (text ? <p className="ch-notice" role="alert">{text}</p> : null);

/** A person or chat to tick in a dialog's list; children: what is said under the name */
export function PickRow({ id, name, initials, photo, online, picked, onPick, children }: { id: string; name: string; initials: string; photo: string; online?: boolean; picked: boolean; onPick: () => void; children?: ReactNode }) {
    return (
        <li>
            <label className="ch-person ch-pick-row">
                <input type="checkbox" checked={picked} onChange={onPick} />
                <Face id={id} initials={initials} photo={photo} online={online} />
                <span className="ch-person-text"><b>{name}</b>{children}</span>
            </label>
        </li>
    );
}
