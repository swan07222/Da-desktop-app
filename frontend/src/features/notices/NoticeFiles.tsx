import { fmtBytes } from '../../shared/lib/format';
import { Ic } from '../../shared/ui/bits';

export type NoticeFile = { name: string; size: number };

/** An announcement's attachments, each saved with a press */
export function NoticeFiles({ id, files }: { id: string; files?: NoticeFile[] }) {
    if (!files?.length) return null;
    return (
        <ul className="nb-files">
            {files.map((f, i) => (
                <li key={`${f.name}-${f.size}`}><a href={`/notices/${encodeURIComponent(id)}/file/${i}`} download={f.name}><Ic name="download" />{f.name}</a> <small>{fmtBytes(f.size)}</small></li>
            ))}
        </ul>
    );
}
