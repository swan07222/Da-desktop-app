import { useEffect, useState } from 'react';
import { type Festival, festivals, watchFestival } from './festivals';
import './FestivalBanner.css';

export function FestivalBanner({ lang }: { lang: 'zh' | 'en' }) {
    // Keep the first render identical to the pre-rendered public homepage.
    const [id, setId] = useState<Festival>();
    useEffect(() => {
        const clock = watchFestival(setId);
        document.addEventListener('visibilitychange', clock.refresh);
        window.addEventListener('pageshow', clock.refresh);
        return () => {
            clock.stop();
            document.removeEventListener('visibilitychange', clock.refresh);
            window.removeEventListener('pageshow', clock.refresh);
        };
    }, []);
    if (!id) return null;
    const [zh, en, verse, backgroundColor] = festivals[id];
    return (
        <div className="festival" style={{ backgroundColor }}>
            <img src={`/static/img/festivals/${id}.png`} width={672} height={300} alt="" />
            <div className="festival-caption">
                <strong lang={lang}>{lang === 'zh' ? zh : en}</strong>
                <span lang="zh-CN">{lang === 'zh' ? verse : zh}</span>
            </div>
        </div>
    );
}
