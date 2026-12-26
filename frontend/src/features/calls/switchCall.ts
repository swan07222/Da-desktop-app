import { t } from '../../shared/i18n/i18n';
import { confirm } from '../../shared/ui/overlay';
import { calls } from './callStore';

/** Before calling someone while in another call: that call ends, so it is asked first (true: go on) */
export const okToSwitch = async () => !calls().get().active || confirm(t('calls.switchConfirm'), { ok: t('calls.switchOk'), danger: true });
