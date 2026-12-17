import { t } from './i18n';

type Time = string | number | null | undefined;

// Beijing time = UTC+8
function parts(value: Time) {
    const date = value ? new Date(value) : null;
    if (!date || Number.isNaN(date.getTime())) return null;
    const [day, time] = new Date(date.getTime() + 8 * 3600e3).toISOString().split('T');
    const [year, month, dd] = day.split('-');
    return { year, day: `${month}/${dd}`, time: time.slice(0, 5) };
}
/** Beijing date YYYY-MM-DD (today by default), as the server's dates.dayOf: e.g. the earliest due date a form accepts */
/** The weekday names, Monday first (common.weekdays) */
export const weekdays = () => t('common.weekdays').split(',');
/** 2026-12-01 → 12/1 */
export const monthDay = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

export const beijingDay = (v: Time = Date.now()) => new Date(new Date(v as string | number).getTime() + 8 * 3600e3).toISOString().slice(0, 10);
/** 11/16 04:18 this year, otherwise the date */
export function fmtTime(v: Time) {
    const p = parts(v);
    if (!p) return '-';
    return p.year === parts(Date.now())!.year ? `${p.day} ${p.time}` : `${p.year}/${p.day}`;
}
export const fmtTimeFull = (v: Time) => (parts(v) ? new Date(v!).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '');
export function fmtMinute(v: Time) {
    const p = parts(v);
    return p ? `${p.year}/${p.day} ${p.time}` : '-';
}
export const fmtDay = (v: Time) => fmtMinute(v).split(' ')[0];
export function fmtAgo(v: Time) {
    const ms = Date.now() - (v ? new Date(v).getTime() : 0);
    if (!v || ms < 0 || ms > 30 * 24 * 3600e3) return '';
    const min = Math.floor(ms / 60000);
    if (min < 1) return t('common.timeAgo.justNow');
    if (min < 60) return t('common.timeAgo.minAgo', { n: min });
    const h = Math.floor(min / 60);
    if (h < 24) return t('common.timeAgo.hoursAgo', { n: h });
    return t('common.timeAgo.daysAgo', { n: Math.floor(h / 24) });
}
const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];
/**
 * Sizes: 512 B, 1.5 KB, 2.25 GB. digits: decimals above bytes (by default one, two from GB up);
 * trim: a whole number without decimals (2 MB, not 2.0 MB)
 */
export function fmtBytes(bytes: unknown, { digits, trim = false }: { digits?: number; trim?: boolean } = {}) {
    let n = Number(bytes) || 0;
    let i = 0;
    while (n >= 1024 && i < UNITS.length - 1) { n /= 1024; i += 1; }
    if (!i) return `${n} B`;
    return `${n.toFixed(trim && n % 1 === 0 ? 0 : (digits ?? (i >= 3 ? 2 : 1)))} ${UNITS[i]}`;
}
/** Sizes of running transfers: one decimal in every unit */
export const fmtTransfer = (bytes: unknown) => fmtBytes(bytes, { digits: 1 });
/** Lengths are always seconds with two decimals: 1234.56 s */
export function fmtDur(seconds: unknown) {
    const raw = Number(seconds) || 0;
    return raw <= 0 ? '-' : `${(Math.round(raw * 100) / 100).toFixed(2)} s`;
}
/** seconds → [h:]mm:ss */
export function fmtClock(sec: unknown) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return `${h ? `${h}:` : ''}${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
/**
 * Pay in RMB: the server converts every amount to fen (shots/pricing.js cnyMinorOf, payouts money.fenOfUsd) the way
 * statements book them, so the browser never converts USD itself and never needs a rate. ¥12.30 from 1230
 */
export const fmtCnyMinor = (minor: unknown) => `¥${((Number(minor) || 0) / 100).toFixed(2)}`;
