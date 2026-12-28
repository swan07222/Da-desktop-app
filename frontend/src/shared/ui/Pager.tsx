import type { Paged } from '../lib/types';
import { t } from '../i18n/i18n';

/** "51–100 of 230", with the way to the page before and after. param: the page number's name in the address, when a page has two lists */
export function Pager({ p, href, param = 'page' }: { p: Paged; href: string; param?: string }) {
    if (p.pages <= 1) return null;
    const to = (n: number) => `${href}&${param}=${n}`;
    return (
        <nav className="pager" aria-label={t('ui.bits.pages')}>
            <span>{t('ui.bits.of', { from: p.from, to: p.to, total: p.total })}</span>
            {p.page > 1 && <a className="btn" href={to(p.page - 1)} rel="prev">{t('ui.bits.previous')}</a>}
            {p.page < p.pages && <a className="btn" href={to(p.page + 1)} rel="next">{t('ui.bits.next')}</a>}
        </nav>
    );
}
