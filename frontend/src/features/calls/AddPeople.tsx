import { useState } from 'react';
import { t } from '../../shared/i18n/i18n';
import { Modal } from '../../shared/ui/overlay';
import { usePeopleList } from '../chat/people';
import { loadFailed } from '../chat/store';
import { sayCallError } from './callErrors';
import { calls } from './callStore';
import type { CallView } from './callTypes';
import { PersonPick } from './PersonPick';

/** Add people to the call: studio people from the chat directory (the server checks again who may be added) */
export function AddPeople({ call, me, onClose }: { call: CallView; me: string; onClose: () => void }) {
    const { people: d, failed, retry } = usePeopleList();
    const [q, setQ] = useState('');
    const [picked, setPicked] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);
    const inCall = new Set(call.people.map((p) => p.id));
    const rows = (d?.people || [])
        .filter((p) => p.id !== me && !inCall.has(p.id) && !p.groups.some((g) => g.kind === 'client'))
        .filter((p) => !q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase()));
    const flip = (id: string) => setPicked((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
    const add = async () => {
        setBusy(true);
        try {
            await calls().invite(picked);
            onClose();
        } catch (e) {
            sayCallError(e);
        } finally { setBusy(false); }
    };
    return (
        <Modal title={t('calls.addPeople')} onClose={onClose} className="call-add">
            <input type="search" className="call-add-search" data-autofocus value={q} placeholder={t('calls.searchPeople')} aria-label={t('calls.searchPeople')} onChange={(e) => setQ(e.target.value)} />
            <ul className="call-add-list">
                {!d && !failed && <li className="call-add-none">{t('calls.loading')}</li>}
                {failed && <li className="call-add-none" role="alert">{loadFailed()} <button type="button" className="call-tool" onClick={retry}>{t('chat.dialogs.retryLoadingContacts')}</button></li>}
                {d && !rows.length && <li className="call-add-none">{q.trim() ? t('chat.dialogs.noOneMatchesThatName') : t('calls.nobodyToAdd')}</li>}
                {rows.map((p) => (
                    <li key={p.id}>
                        <PersonPick person={p} picked={picked.includes(p.id)} onFlip={() => flip(p.id)} />
                    </li>
                ))}
            </ul>
            <div className="call-add-foot">
                <button type="button" className="call-tool" onClick={onClose}>{t('common.cancel')}</button>
                <button type="button" className="call-tool is-primary" disabled={!picked.length || busy} onClick={add}>{t('calls.ringThem', { n: picked.length })}</button>
            </div>
        </Modal>
    );
}
