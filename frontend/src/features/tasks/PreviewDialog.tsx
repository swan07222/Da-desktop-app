import { useEffect, useRef } from 'react';
import { t } from '../../shared/i18n/i18n';
import { Ic } from '../../shared/ui/bits';
import { Dialog } from '../../shared/ui/overlay';

export type Preview = { src: string; title: string; note: string; at?: number };

/** The video of a shot; from a time in a note it opens paused at that moment. */
export function PreviewDialog({ p, onClose }: { p: Preview; onClose: () => void }) {
    const video = useRef<HTMLVideoElement>(null);
    useEffect(() => {
        const v = video.current!;
        if (p.at === undefined) v.play().catch(() => {}); // else: people press play
        return () => { v.pause(); v.removeAttribute('src'); v.load(); };
    }, [p]);
    return (
        <Dialog className="og-modal" onClose={onClose} label={p.title}>
            <div className="og-modal-box">
                <div className="og-modal-head">
                    <span className="og-modal-title">{p.title}</span>
                    <button type="button" className="og-modal-close" aria-label={t('page.org-work.closePreview')} onClick={onClose}><Ic name="x" /></button>
                </div>
                <video ref={video} src={p.src} controls playsInline preload={p.at === undefined ? 'none' : 'auto'}
                    onLoadedMetadata={(e) => {
                        if (p.at === undefined) return;
                        const v = e.currentTarget;
                        v.currentTime = Math.min(p.at, Math.max(0, (v.duration || p.at) - 0.05));
                        v.pause();
                    }} />
                <p className="og-modal-note">{p.note}</p>
            </div>
        </Dialog>
    );
}
