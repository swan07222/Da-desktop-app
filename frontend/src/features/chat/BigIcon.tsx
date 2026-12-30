import { useEffect, useState } from 'react';
import { useReconnect } from '../../shared/lib/live';
import { useStore } from '../../shared/lib/store';
import { art, codeOf, iconSrc, isStill, loadArt } from './art';

/** An icon sent alone: large, and moving when there is a moving one (not for people who asked Windows for less motion) */
export function BigIcon({ icon }: { icon: string }) {
    const pack = useStore(art, (s) => s.pack);
    const [bad, setBad] = useState(false);
    useEffect(() => { void loadArt(); }, []);
    useReconnect(() => { setBad(false); void loadArt(); });
    const code = codeOf(icon);
    const moves = pack?.moving.includes(code) && !bad && !isStill();
    return <span className="ch-big">{moves ? <img src={iconSrc(code, pack!.v)} alt={icon} width={128} height={128} onError={() => setBad(true)} /> : icon}</span>;
}
