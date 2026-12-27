// Handing in a ZIP: the main process's questions first (nobody holds the task any more, so uploading takes it again, maybe for half pay;
// a ZIP that Studio did not check), then the upload. One place for the rows, the details, Studio's page, the banners and Settings
import { call, type StudioShot } from '../../shared/lib/bridge';
import { confirm } from '../../shared/ui/overlay';
import { said, w } from '../../shared/i18n/words';

type Answer = { id?: string; cancelled?: boolean; ask?: 'take' | 'unchecked'; token?: string; zh?: string; en?: string };

const agreed = (a: Answer) => (a.ask === 'unchecked'
    ? confirm(`${said(a) || ''}\n\n${w().notCheckedConfirm}`, { ok: w().uploadAnyway, danger: true })
    : confirm(said(a) || '', { ok: w().takeAndUpload }));

/** A shot's passed ZIP out of Studio → the upload's transfer id; '' when the person said no */
export async function sendFromStudio(taskId: string, pkg: string): Promise<string> {
    let a = await call<Answer | null>('work.fromStudio', taskId, pkg);
    if (a?.ask) {
        if (!(await agreed(a))) return '';
        a = await call<Answer | null>('work.fromStudio', taskId, pkg, { take: true });
    }
    return a?.id || '';
}

/** A ZIP picked by hand (answer: what came of picking it, when that was asked elsewhere) → the transfer's id; '' : none was picked, or no */
export async function sendByHand(taskId: string, answer?: Answer): Promise<string> {
    let a: Answer | null = answer ?? await call<Answer | null>('work.upload', taskId);
    while (a?.ask && a.token) {
        if (!(await agreed(a))) return '';
        a = await call<Answer | null>('work.upload', taskId, { confirm: a.token });
    }
    return a?.id || '';
}

/** An upload or download that quitting cut off, on again (Settings) */
export async function recoverTransfer(id: string): Promise<string> {
    const a = await call<(Answer & { taskId?: string; pkg?: string }) | null>('transfer.recover', id);
    if (!a?.ask || !a.taskId) return a?.id || '';
    if (!a.pkg) return sendByHand(a.taskId, a);
    if (!(await agreed(a))) return '';
    return (await call<Answer | null>('work.fromStudio', a.taskId, a.pkg, { take: true }))?.id || '';
}

/**
 * May this shot's ZIP go up: it passed its check, was read, is not handed in, and is not the very ZIP the site refused. row: the
 * person's own task, when it is known here: also not the ZIP the site has for review or returned, nor a copy taken from a review desk
 */
export function canSend(shot: StudioShot | null | undefined, row?: { state: string; sub?: { sha?: string } | null } | null): shot is StudioShot {
    if (!shot?.zip || shot.zip.verifying || shot.handedIn || shot.refused) return false;
    if (row && (shot.site?.desk || (row.state === 'fix' && !shot.fix) || (row.sub?.sha && row.sub.sha === shot.zip.sha256))) return false;
    return shot.site?.desk !== 'reviewer';
}
