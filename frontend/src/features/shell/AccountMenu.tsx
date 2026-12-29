// The account at the bottom of the rail: the role switcher, plan, earnings, the website and signing out
import { useRef, useState } from 'react';
import { go } from '../../app/router';
import type { ViewChoice } from '../../shared/lib/types';
import { openOutside } from '../../app/router';
import { Avatar, Ic } from '../../shared/ui/bits';
import { useMenuKeys } from '../../shared/ui/menuKeys';
import { signOutAsk } from '../session/session';
import { type Places, words as placeWords } from './places';
import { switchView } from './views';
import { w } from '../../shared/i18n/words';

export function Account({ name, email, me, places, views }: { name: string; email: string; me: Parameters<typeof Avatar>[0]['person']; places: Places; views: ViewChoice[] }) {
    const [open, setOpen] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    useMenuKeys(open, () => setOpen(false), box);
    const t = w();
    const openPage = (href: string) => { setOpen(false); void go(href); };
    const shown = views.find((v) => v.on);
    const waiting = views.some((v) => !v.on && v.n > 0);
    return (
        <div className="dk-rail-me" ref={box}>
            <button type="button" className="dk-rail-avatar" aria-haspopup="menu" aria-expanded={open} title={shown ? `${name} · ${shown.name}` : name} onClick={() => setOpen(!open)}>
                <Avatar person={me} />
            </button>
            {shown && <small className="dk-rail-view">{shown.name}</small>}
            {waiting && <span className="dk-rail-dot" aria-label={t.viewWaiting} />}
            {open && (
                <div className="dk-rail-pop" role="menu">
                    <div className="dk-rail-who"><b>{name}</b>{email && <small>{email}</small>}</div>
                    {views.length > 1 && (
                        <fieldset className="dk-views" aria-label={t.switchRole}>
                            <small>{t.switchRole}</small>
                            {views.map((v) => (
                                <button key={v.key} type="button" role="menuitemradio" aria-checked={v.on} className="dk-menu-item" onClick={() => { setOpen(false); if (!v.on) void switchView(v.key); }}>
                                    <span>{v.name}</span>
                                    {v.n > 0 && <span className="dk-view-n" title={t.viewWaiting}>{v.n > 99 ? '99+' : v.n}</span>}
                                </button>
                            ))}
                        </fieldset>
                    )}
                    {places.plan && <button type="button" role="menuitem" className="dk-menu-item" onClick={() => openPage('/plan')}><Ic name="clock" />{placeWords.plan()}</button>}
                    {places.pay && <button type="button" role="menuitem" className="dk-menu-item" onClick={() => openPage('/earnings')}><Ic name="database" />{placeWords.pay()}</button>}
                    {/* the language is in Settings only; the website is one item here (and in Settings → Advanced) */}
                    <button type="button" role="menuitem" className="dk-menu-item" onClick={() => { setOpen(false); openOutside('/start'); }}><Ic name="link" />{t.openWebsite}</button>
                    <button type="button" role="menuitem" className="dk-menu-item" onClick={() => { setOpen(false); void signOutAsk(); }}><Ic name="logout" />{t.signOut}</button>
                </div>
            )}
        </div>
    );
}
