// The app's own words (Studio home, settings, sign-in around the site's): Chinese first, as everywhere on the site.
import { getLang } from './i18n';
import { EN } from './words.en';
import { type Words, ZH } from './words.zh';

export const w = (): Words => (getLang() === 'en' ? EN : ZH);
/** Studio's own words for an error ({ zh, en }) in the language in use */
type Said = { zh?: string; en?: string; hint?: { zh?: string; en?: string } | null };
const pickLang = (x: { zh?: string; en?: string } | null | undefined) => (x ? (getLang() === 'en' ? x.en || x.zh : x.zh || x.en) || '' : '');
/** The main process's words for an error: its own ({ zh, en }), else the ones for its kind (hint). Each is complete, so never both */
export const said = (x: Said | null | undefined) => pickLang(x) || pickLang(x?.hint);
