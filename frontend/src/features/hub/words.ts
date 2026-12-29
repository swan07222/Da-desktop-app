// The words of the teams, trials, first steps and Projects screens (and their chat cards): Chinese first. What the site
// says itself (results, refusals, the checklist's texts) comes from the site in the request's language.
import { getLang } from '../../shared/i18n/i18n';
import { EN } from './words.en';
import { ZH } from './words.zh';

export const hw = () => (getLang() === 'en' ? EN : ZH);
