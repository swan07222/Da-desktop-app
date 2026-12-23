import { Avatar } from '../../shared/ui/bits';

/** One person to tick, in the lists that add people to a call or invite them to a meeting */
export function PersonPick({ person, picked, onFlip }: {
    person: { name: string; group: string; initials: string; photo: string }; picked: boolean; onFlip: () => void;
}) {
    return (
        <label className="call-add-row">
            <input type="checkbox" checked={picked} onChange={onFlip} />
            <Avatar person={person} className="call-av" />
            <span>{person.name}<small>{person.group}</small></span>
        </label>
    );
}
