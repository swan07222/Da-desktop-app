import type { Lang } from './callStore';

/**
 * A past meeting's notes (its finished caption lines, kept when captions were on): read on the Meetings page, each line in the
 * reader's language (the translation) with the speaker's own words, and downloaded as a .txt file.
 */
export type NoteLine = { speaker: string; name: string; lang: Lang; text: string; translation: string; at: number };
export type MeetingNotes = { title: string; startedAt: string; endedAt: string; dropped: boolean; lines: NoteLine[] };

/** The line in the reader's language, and the original words when that is a translation ('' when it isn't) */
export function readLine(l: NoteLine, lang: Lang): { main: string; original: string } {
    if (l.lang === lang || !l.translation) return { main: l.text, original: '' };
    return { main: l.translation, original: l.text };
}

const two = (n: number) => String(n).padStart(2, '0');
/** The time of day of a line, Beijing time as everywhere on the site (not the computer's own zone), like 14:05:09 */
export const clock = (ms: number) => {
    const d = new Date(ms + 8 * 3600e3);
    return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`;
};

/** The notes as plain text: a heading, then one line each (time, name, words), the original words beneath a translation */
export function notesText(n: MeetingNotes, lang: Lang, heading: string): string {
    const out = [heading, ''];
    for (const l of n.lines) {
        const { main, original } = readLine(l, lang);
        out.push(`[${clock(l.at)}] ${l.name}: ${main}`);
        if (original) out.push(`    (${original})`);
    }
    return `${out.join('\r\n')}\r\n`;
}

/** A file name for the notes: the meeting's title (letters, digits, dashes) and its date */
export function notesFileName(n: MeetingNotes): string {
    const day = String(n.startedAt || '').slice(0, 10) || 'meeting';
    const title = String(n.title || '').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    return `${title ? `${title}-` : ''}${day}-notes.txt`;
}

/** Download text as a file (a link to a Blob, clicked) */
export function downloadText(name: string, text: string) {
    const url = URL.createObjectURL(new Blob([`﻿${text}`], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
