import { useEffect, useState } from 'react';
import { getLang, t } from '../../shared/i18n/i18n';
import { useReconnect } from '../../shared/lib/live';
import { useStore } from '../../shared/lib/store';
import { cx } from '../../shared/ui/bits';
import { art, gifSrc, iconSrc, isStill, keepIcon, loadArt, recentIcons, type Art, type Gif } from './art';
import own from './emoji.json';

/** The app's own few icons, for as long as the site's list cannot be read */
const OWN: Art['groups'] = own.map((g) => ({ ...g, icons: g.icons.map((icon) => [icon, '', '']) }));

/** Icons and GIFs, above the message box. An icon goes into the text (sent alone it shows large); a GIF is sent at once. onGif: none while a message is edited */
export function ChatPicker({ onIcon, onGif, onClose }: { onIcon: (icon: string) => void; onGif?: (gif: Gif, src: string) => void; onClose: () => void }) {
    const { pack, failed } = useStore(art);
    const [recent] = useState(recentIcons);
    const [picked, setTab] = useState<number | 'gif' | 'recent'>(recent.length ? 'recent' : 0);
    useEffect(() => { void loadArt(); }, []);
    useReconnect(() => void loadArt());
    const lang = getLang() === 'zh' ? 'zh' : 'en';
    const groups = pack?.groups || (failed ? OWN : []);
    const tab = picked === 'gif' && !onGif ? 0 : picked;
    const names = new Map(groups.flatMap((g) => g.icons.map(([icon, zh, en]) => [icon, lang === 'zh' ? zh : en] as const)));
    const shown = tab === 'recent' ? recent : tab === 'gif' ? [] : (groups[tab]?.icons || []).map(([icon]) => icon);
    const pill = (key: typeof tab, name: string) => <button key={key} type="button" className={cx('ch-picker-tab', tab === key && 'is-on')} aria-pressed={tab === key} onClick={() => setTab(key)}>{name}</button>;
    return (
        // biome-ignore lint/a11y/noStaticElementInteractions: Escape anywhere in it closes it
        <div className="ch-picker" role="group" aria-label={t('chat.ChatPicker.title')} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
            <div className="ch-picker-tabs">
                {onGif && pill('gif', 'GIF')}
                {recent.length > 0 && pill('recent', t('chat.ChatPicker.recent'))}
                {groups.map((g, i) => pill(i, g[lang]))}
            </div>
            {!pack && (
                <p className="ch-picker-note" role="status">
                    {failed ? <>{t('chat.ChatPicker.failed')} <button type="button" className="ch-retry" onClick={() => void loadArt()}>{t('common.tryAgain')}</button></> : t('chat.ChatPicker.loading')}
                </p>
            )}
            {tab === 'gif' ? pack && (
                <div key="gif" className="ch-picker-grid is-gif">
                    {pack.gifs.map((g) => {
                        // (the same picture as the large icon where there is one: smaller to load)
                        const moves = pack.moving.includes(g.id);
                        return (
                            <button key={g.id} type="button" title={g[lang]} aria-label={g[lang]} onClick={() => onGif!(g, gifSrc(g.id, pack.v))}>
                                {moves && isStill() ? String.fromCodePoint(...g.id.split('_').map((c) => parseInt(c, 16)))
                                    : <img src={moves ? iconSrc(g.id, pack.v) : gifSrc(g.id, pack.v)} alt="" loading="lazy" width={72} height={72} />}
                            </button>
                        );
                    })}
                </div>
            ) : (
                <div key={tab} className="ch-picker-grid">
                    {shown.map((icon) => <button key={icon} type="button" title={names.get(icon) || undefined} aria-label={names.get(icon) || icon} onClick={() => { keepIcon(icon); onIcon(icon); }}>{icon}</button>)}
                </div>
            )}
        </div>
    );
}
