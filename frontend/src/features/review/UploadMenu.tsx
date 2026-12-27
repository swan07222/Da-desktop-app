import { openOutside } from '../../app/router';
import { w } from '../../shared/i18n/words';
import { t as tr } from '../../shared/i18n/i18n';
import { Menu } from '../../shared/ui/Menu';
import { askAboutShot } from '../chat/ask';
import { useStudioCopy } from '../studio/StudioButtons';

type Ref = { taskId: string; code: string; url: string; website: string };

/**
 * The ⋯ of an upload: everything but deciding. Studio (a read-only copy; fix: an editable one, where a fix can be handed in), a
 * word with the tasker, the website. busy: what Studio is doing with it now, for the row to say; look: the read-only copy, for a
 * button of its own
 */
export function useUploadMenu(x: Ref, { file, fix }: { file: boolean; fix: boolean }) {
    const t = w();
    const upload = { org: '', taskId: x.taskId, code: x.code, url: x.url };
    const look = useStudioCopy({ ...upload, mode: 'review' });
    const mend = useStudioCopy({ ...upload, mode: 'fix' });
    const busy = look.busy || mend.busy;
    return {
        busy,
        look: { off: Boolean(busy || look.missing), title: look.missing || t.rvStudioLook, go: () => void look.go() },
        menu: (
            <Menu label="⋯" title={t.rvMoreOf(x.code || x.taskId)} align="right" className="rv-more" items={[
                file && { label: t.reviewInStudio, icon: 'eye', disabled: Boolean(busy || look.missing), title: look.missing || t.rvStudioLook, onClick: () => void look.go() },
                file && fix && { label: t.fixInStudio, icon: 'pencil', disabled: Boolean(busy || mend.missing), title: mend.missing || t.fixForTeam, onClick: () => void mend.go() },
                { label: tr('workbench.Row.askAboutThisShot'), icon: 'chat', onClick: () => void askAboutShot(x.taskId) },
                { label: t.rvWebsite, icon: 'link', onClick: () => openOutside(x.website) }
            ]} />
        )
    };
}
