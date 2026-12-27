import { t } from '../../shared/i18n/i18n';
import { toast } from '../../shared/ui/overlay';

/** The words' key (calls.error.<key>) for what the server or the store said went wrong */
const errorKey = (m: string) => (['presenting', 'device', 'full', 'captions busy', 'captions off', 'too many calls', 'busy', 'notfound', 'locked', 'nothost', 'notin', 'notwaiting', 'too many tries', 'too many rooms', 'toomanyrooms', 'not allowed', 'person not found', 'toolong', 'slowdown'].includes(m) ? m.replace(/ /g, '-') : 'failed');

/** otherwise: the key for a reason that has no words of its own */
export const sayCallError = (e: unknown, otherwise = 'failed') => {
    const key = errorKey((e as Error).message);
    toast.error(t(`calls.error.${key === 'failed' ? otherwise : key}`));
};

/** A button's action on the call: what goes wrong is said */
export const act = (f: () => Promise<unknown>) => () => { f().catch((e) => sayCallError(e)); };
