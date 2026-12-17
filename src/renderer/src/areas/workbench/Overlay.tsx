import { t } from '../../core/i18n';
import { Dialog } from '../../ui/overlay';
import { OverlayPlayer } from '../../ui/OverlayPlayer';

export type Compare = { base: string; top: string; title: string; note?: string };

export function OverlayDialog({ c, onClose }: { c: Compare; onClose: () => void }) {
    const title = t('workbench.Overlay.compare') + c.title;
    return (
        <Dialog className="ovl-dialog" onClose={onClose} label={title}>
            <div className="ovl-dialog-head">
                <strong className="ovl-dialog-title">{title}</strong>
                <button type="button" className="ovl-btn ovl-dialog-close" aria-label={t('common.close')} onClick={onClose}>✕</button>
            </div>
            <p className="ovl-dialog-note">{c.note || t('workbench.Overlay.theOriginalIsUnderneathAnd')}</p>
            <div className="ovl-dialog-body"><OverlayPlayer base={c.base} top={c.top} /></div>
        </Dialog>
    );
}
