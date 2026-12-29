// The chat's cards: a team invitation or join request (answered here), and a project post of the read-only channel.
import { useState } from 'react';
import { cx, Ic } from '../../shared/ui/bits';
import { go } from '../../app/router';
import { act, lookAtWaiting } from './api';
import { hw } from './words';

type TeamCard = { type: 'invite' | 'request'; teamId: string; id: string; team: string; state: string; canAnswer: boolean; canCancel: boolean; note: string };
type HallCard = { type: 'hall'; id: string; state?: 'open' | 'closed' | 'deleted'; title?: string; kind?: string; replyBy?: string };
export type Card = TeamCard | HallCard;

/** Where an answer to a card goes */
export function cardPath(c: TeamCard, how: 'accept' | 'decline' | 'cancel') {
    const team = encodeURIComponent(c.teamId);
    return c.type === 'invite' ? `/api/v1/teams/invites/${team}/${how}` : `/api/v1/teams/${team}/requests/${encodeURIComponent(c.id)}/${how}`;
}

export function ChatCard({ card, onDone }: { card: Card; onDone: () => void }) {
    const t = hw();
    const [busy, setBusy] = useState(false);
    if (card.type === 'hall') {
        if (card.state === 'deleted') return <span className="hb-card"><i>{t.projectGone}</i></span>;
        return (
            <span className="hb-card">
                <small>{t.projectCard}{card.kind ? ` · ${t.kind[card.kind] || card.kind}` : ''}{card.state ? ` · ${card.state === 'open' ? t.open : t.closed}` : ''}</small>
                <b>{card.title}</b>
                {card.replyBy && <small>{t.replyBy(card.replyBy)}</small>}
                <button type="button" className="btn btn-small" onClick={() => void go(`/desk/hall/${card.id}`)}><Ic name="file" />{t.viewProject}</button>
            </span>
        );
    }
    const answer = async (how: 'accept' | 'decline' | 'cancel') => {
        setBusy(true);
        await act(cardPath(card, how));
        setBusy(false);
        onDone();
        void lookAtWaiting();
    };
    return (
        <span className="hb-card">
            <b>{card.type === 'invite' ? t.cardInvite(card.team) : t.cardRequest(card.team)}</b>
            {card.note && <span>{card.note}</span>}
            <small className={cx('hb-state', `is-${card.state}`)}>{t.cardState[card.state] || card.state}</small>
            {(card.canAnswer || card.canCancel) && (
                <span className="dk-actions">
                    {card.canAnswer && <>
                        <button type="button" className="btn btn-small btn-primary" disabled={busy} onClick={() => void answer('accept')}>{t.accept}</button>
                        <button type="button" className="btn btn-small" disabled={busy} onClick={() => void answer('decline')}>{t.decline}</button>
                    </>}
                    {card.canCancel && <button type="button" className="btn btn-small" disabled={busy} onClick={() => void answer('cancel')}>{t.cancelRequest}</button>}
                </span>
            )}
        </span>
    );
}
