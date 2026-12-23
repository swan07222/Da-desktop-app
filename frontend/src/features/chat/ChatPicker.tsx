import { useState } from 'react';
import { getLang } from '../../shared/i18n/i18n';
import { Modal, toast } from '../../shared/ui/overlay';
import categories from './emoji.json';

type Gif = (typeof import('./gifs.json'))[number];

// A static draft thumbnail must never replace the animated file in the upload.
const stills = new WeakMap<File, string>();
export const gifStill = (file: File) => matchMedia('(prefers-reduced-motion: reduce)').matches ? stills.get(file) : undefined;

export function pickerLabel(allowGif: boolean) {
    if (getLang() === 'zh') return allowGif ? '表情与动图' : '表情';
    return allowGif ? 'Emoji & GIFs' : 'Emoji';
}

export function ChatPicker({ close, insert, attach }: {
    close: () => void;
    insert: (icon: string) => void;
    attach?: (file: File) => void;
}) {
    const lang = getLang();
    const [category, choose] = useState(0);
    const [pack, setPack] = useState<Gif[]>();
    const [animated, showGifs] = useState(false);
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    async function load() {
        showGifs(true);
        if (pack) return;
        try {
            setPack((await import('./gifs.json')).default);
        } catch {
            showGifs(false);
            toast.error(lang === 'zh' ? '动图加载失败' : 'Could not load GIFs');
        }
    }
    function pick(item: Gif) {
        const bytes = Uint8Array.from(atob(item.gif), c => c.charCodeAt(0));
        const file = new File([bytes], item.id + '.gif', { type: 'image/gif' });
        stills.set(file, 'data:image/png;base64,' + item.png);
        attach?.(file);
        close();
    }
    return (
        <Modal title={pickerLabel(!!attach)} className="ch-picker" onClose={close}>
            {attach && <div className="ch-picker-tabs">
                <button type="button" aria-pressed={!animated} onClick={() => showGifs(false)}>{pickerLabel(false)}</button>
                <button type="button" aria-pressed={animated} onClick={() => void load()}>{lang === 'zh' ? '动图' : 'GIFs'}</button>
            </div>}
            {animated && attach ? (
                <div className="ch-picker-grid is-gif" aria-busy={!pack}>
                    {pack?.map(item => <button key={item.id} type="button" title={item[lang]} onClick={() => pick(item)}>
                        <img alt={item[lang]} src={reduced ? 'data:image/png;base64,' + item.png : 'data:image/gif;base64,' + item.gif} />
                    </button>)}
                </div>
            ) : <>
                <div className="ch-picker-groups">
                    {categories.map((group, i) => <button key={group.en} type="button" aria-pressed={category === i} onClick={() => choose(i)}>{group[lang]}</button>)}
                </div>
                <div className="ch-picker-grid">
                    {categories[category].icons.map(icon => <button key={icon} type="button" onClick={() => { insert(icon); close(); }}>{icon}</button>)}
                </div>
            </>}
        </Modal>
    );
}
