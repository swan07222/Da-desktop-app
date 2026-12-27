import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { w } from '../../shared/i18n/words';
import { t as tr } from '../../shared/i18n/i18n';
import { Ic } from '../../shared/ui/bits';
import { Modal } from '../../shared/ui/overlay';
import { clock, markTime } from './rules';
import type { DraftMark } from './types';

/** A frame taken from the video, to draw on */
export type Frame = { picture: HTMLCanvasElement; t: number };
type Line = [number, number][];
const RED = '#ff2d2d';

/** The frame on screen. A jump still on its way is waited for: the picture and its time belong together */
export async function takeFrame(video: HTMLVideoElement, fps: number): Promise<Frame> {
    video.pause();
    if (video.seeking) await new Promise<void>((done) => { video.addEventListener('seeked', () => done(), { once: true }); setTimeout(done, 3000); });
    const picture = document.createElement('canvas');
    picture.width = video.videoWidth;
    picture.height = video.videoHeight;
    picture.getContext('2d')!.drawImage(video, 0, 0, picture.width, picture.height);
    return { picture, t: markTime(video.currentTime || 0, fps) };
}

/** As the website sends it: a JPEG of at most 1600 px */
function toJpeg(canvas: HTMLCanvasElement) {
    const scale = Math.min(1, 1600 / Math.max(canvas.width, canvas.height));
    const out = document.createElement('canvas');
    out.width = Math.round(canvas.width * scale);
    out.height = Math.round(canvas.height * scale);
    out.getContext('2d')!.drawImage(canvas, 0, 0, out.width, out.height);
    return out.toDataURL('image/jpeg', 0.85);
}

/** Draw on the frame with a red pen, and say in a few words what is wrong (either may be left out) */
export function Marker({ frame, onSave, onClose }: { frame: Frame; onSave: (m: DraftMark) => void; onClose: () => void }) {
    const t = w();
    const canvas = useRef<HTMLCanvasElement>(null);
    const note = useRef<HTMLInputElement>(null);
    const [lines, setLines] = useState<Line[]>([]);
    const now = useRef<Line | null>(null);
    const { width, height } = frame.picture;

    const redraw = (all: Line[]) => {
        const c = canvas.current?.getContext('2d');
        if (!c) return;
        c.drawImage(frame.picture, 0, 0);
        c.strokeStyle = RED;
        c.lineWidth = Math.max(3, Math.round(width / 320));
        c.lineCap = 'round';
        c.lineJoin = 'round';
        for (const line of now.current ? [...all, now.current] : all) {
            c.beginPath();
            line.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
            // a press without a move is a dot
            if (line.length === 1) c.lineTo(line[0][0] + 0.1, line[0][1]);
            c.stroke();
        }
    };
    // biome-ignore lint/correctness/useExhaustiveDependencies: redraw is new each time; it draws these
    useEffect(() => redraw(lines), [lines, frame]);

    const place = (e: PointerEvent): [number, number] => {
        const r = canvas.current!.getBoundingClientRect();
        return [(e.clientX - r.left) * width / r.width, (e.clientY - r.top) * height / r.height];
    };
    const down = (e: PointerEvent<HTMLCanvasElement>) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        now.current = [place(e)];
        redraw(lines);
    };
    const move = (e: PointerEvent) => {
        if (!now.current) return;
        now.current.push(place(e));
        redraw(lines);
    };
    const up = () => {
        if (!now.current) return;
        const line = now.current;
        now.current = null;
        setLines((l) => [...l, line]);
        // the dialog asks before it throws typed words away; a drawing counts too (overlay.tsx Dialog hears "input" events)
        note.current?.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const undo = () => setLines((l) => l.slice(0, -1));

    return (
        <Modal title={t.rvMarkTitle(clock(frame.t))} onClose={onClose} wide className="rv-marker">
            <p className="rv-marker-lead">{t.rvMarkLead}</p>
            <canvas ref={canvas} width={width} height={height} role="img" aria-label={t.rvMarkPicture(clock(frame.t))}
                style={{ width: `min(100%, calc((100vh - 218px) * ${(width / height).toFixed(4)}))` }}
                onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
            <form className="rv-marker-foot" onSubmit={(e) => { e.preventDefault(); onSave({ image: toJpeg(canvas.current!), t: frame.t, note: note.current!.value.trim() }); }}>
                <input ref={note} type="text" className="rv-input" maxLength={300} placeholder={t.rvMarkNote} aria-label={t.rvMarkNote} data-autofocus />
                <button type="button" className="btn" disabled={!lines.length} onClick={undo}><Ic name="undo" />{t.rvUndo}</button>
                <button type="button" className="btn" onClick={onClose}>{tr('common.cancel')}</button>
                <button type="submit" className="btn btn-primary">{t.rvMarkSave}</button>
            </form>
        </Modal>
    );
}
