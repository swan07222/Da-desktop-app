import { t } from '../../shared/i18n/i18n';
import { IconButton } from '../../shared/ui/bits';
import { Dialog } from '../../shared/ui/overlay';
import { OverlayPlayer } from '../../shared/ui/OverlayPlayer';

export type Compare = { base: string; top: string; title: string; note?: string };

export function OverlayDialog({ c, onClose }: { c: Compare; onClose: () => void }) {
    const title = t('workbench.Overlay.compare') + c.title;
    return (
        <Dialog className="ovl-dialog" onClose={onClose} label={title}>
            <div className="ovl-dialog-head">
                <strong className="ovl-dialog-title">{title}</strong>
                <IconButton label={t('common.close')} onClick={onClose} />
            </div>
            <p className="ovl-dialog-note">{c.note || t('workbench.Overlay.theOriginalIsUnderneathAnd')}</p>
            <div className="ovl-dialog-body"><OverlayPlayer base={c.base} top={c.top} /></div>
        </Dialog>
    );
}
