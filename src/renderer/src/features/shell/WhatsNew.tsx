// "What's new" once after the app was updated: the version this PC ran last is kept (localStorage); a newer one shows its
// notes (the update's own notes when the main process has them, else the app's list below), once.
import { useEffect, useState } from 'react';
import { call, type AppInfo } from '../../shared/lib/bridge';
import { getLang } from '../../shared/i18n/i18n';
import { Modal } from '../../shared/ui/overlay';
import { w } from '../../shared/i18n/words';

/** This version's notes were seen: kept only once they were on screen and put away (an app closed first shows them again) */
const seen = (version: string) => { try { localStorage.setItem('m3d.seenVersion', version); } catch { /* private */ } };

export function WhatsNew() {
    const [shown, setShown] = useState<{ version: string; notes: string } | null>(null);
    useEffect(() => {
        void call<AppInfo>('app.info').then((i) => {
            let last = '';
            try { last = localStorage.getItem('m3d.seenVersion') || ''; } catch { return; }
            // the first start on this PC is not an update: this version counts as seen now
            if (!last) { seen(i.version); return; }
            if (last === i.version) return;
            const own = i.update?.latest?.version === i.version ? i.update.latest.notes?.[getLang() === 'zh' ? 'zh' : 'en'] : '';
            setShown({ version: i.version, notes: own || '' });
        }).catch(() => {});
    }, []);
    if (!shown) return null;
    const t = w();
    const close = () => { seen(shown.version); setShown(null); };
    return (
        <Modal title={t.whatsNew(shown.version)} onClose={close} className="dk-whatsnew">
            {shown.notes ? <p className="dk-pre">{shown.notes}</p> : <ul>{t.whatsNewList.map((x) => <li key={x}>{x}</li>)}</ul>}
            <p className="dl-note">{t.whatsNewBack}</p>
            <button type="button" className="btn btn-primary" onClick={close}>{t.ok}</button>
        </Modal>
    );
}
