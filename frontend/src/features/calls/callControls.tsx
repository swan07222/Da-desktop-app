// The controls and small parts that the corner dock (CallLayer) and the meeting's page (MeetingScreen) both show
import { t } from '../../shared/i18n/i18n';
import { call, type AppInfo } from '../../shared/lib/bridge';
import { useNow } from '../../shared/lib/hooks';
import { cx, Ic } from '../../shared/ui/bits';
import { confirm, toast } from '../../shared/ui/overlay';
import { act } from './callErrors';
import { calls } from './callStore';
import type { Active, CallView, Lang } from './callTypes';

/** The call's time (m:ss): its own small part, so the second ticking re-renders only these few characters */
export function Elapsed({ since }: { since: number }) {
    const s = Math.max(0, Math.floor((useNow(1000) - since) / 1000));
    return <>{`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`}</>;
}

/** The meeting's link, copied for sharing */
export function copyLink(code: string) {
    // the site's own address (the window's origin is app://m3d, which nobody else can open)
    void call<AppInfo>('app.info').then((info) => (info?.site || '').replace(/\/+$/, ''), () => '').then((site) => {
        if (!site) { toast.error(t('common.thatDidNotWorkPlease')); return; }
        const url = `${site}/meet/${encodeURIComponent(code)}`;
        navigator.clipboard?.writeText(url).then(() => toast(t('calls.meet.linkCopied')), () => toast.error(t('common.thatDidNotWorkPlease')));
    });
}

/** My microphone and my sound, on or off */
export function MuteButtons({ active }: { active: Active }) {
    const store = calls();
    return (
        <>
            <button type="button" className={cx('call-btn', active.muted && 'is-off')} onClick={act(store.toggleMute)} aria-pressed={active.muted} aria-label={active.muted ? t('calls.unmute') : t('calls.mute')} title={active.muted ? t('calls.unmute') : t('calls.mute')}><Ic name={active.muted ? 'mic-off' : 'mic'} /></button>
            <button type="button" className={cx('call-btn', active.deafened && 'is-off')} onClick={act(store.toggleDeafen)} aria-pressed={active.deafened} aria-label={active.deafened ? t('calls.undeafen') : t('calls.deafen')} title={active.deafened ? t('calls.undeafen') : t('calls.deafen')}><Ic name="headphones" /></button>
        </>
    );
}

export function CaptionsButton({ call: c }: { call: CallView }) {
    return (
        <button type="button" className={cx('call-tool', c.captions && 'is-on')} aria-pressed={c.captions} onClick={act(() => calls().setCaptions(!c.captions))}>
            <Ic name="captions" />{c.captions ? t('calls.captionsOn') : t('calls.captionsOff')}
        </button>
    );
}

/** A host lets nobody else in, or opens the meeting again */
export function LockButton({ locked }: { locked: boolean }) {
    return (
        <button type="button" className={cx('call-tool', locked && 'is-on')} aria-pressed={locked} onClick={act(() => calls().host('lock', { on: !locked }))}>
            <Ic name="lock" />{locked ? t('calls.meet.locked') : t('calls.meet.lock')}
        </button>
    );
}

/** The language I speak and read in calls; labelled: the select is inside a <label>, else it names itself */
export function LangSelect({ lang, named = false }: { lang: Lang; named?: boolean }) {
    return (
        <select value={lang} aria-label={named ? t('calls.myLanguage') : undefined} onChange={(e) => { void calls().setLang(e.target.value as Lang).catch(() => toast.error(t('common.thatDidNotWorkPlease'))); }}>
            <option value="zh">中文</option>
            <option value="en">English</option>
        </select>
    );
}

/** A host's answer to someone waiting to join */
export function AdmitButtons({ account }: { account: string }) {
    const answer = (allow: boolean) => act(() => calls().host('admit', { account, allow }));
    return (
        <>
            <button type="button" className="call-tool is-primary" onClick={answer(true)}>{t('calls.meet.admit')}</button>
            <button type="button" className="call-tool" onClick={answer(false)}>{t('calls.meet.deny')}</button>
        </>
    );
}

/** Whether a person is heard: their microphone as it is, not a button */
export function MicState({ mic }: { mic: 'on' | 'off' | '' }) {
    if (!mic) return null;
    const words = mic === 'off' ? t('calls.meet.micOff') : t('calls.meet.micOn');
    return <span className={cx('call-mic', mic === 'off' && 'is-off')} role="img" aria-label={words} title={words}><Ic name={mic === 'off' ? 'mic-off' : 'mic'} /></span>;
}

/** What a host can do to someone in the meeting: mute them (while they are heard), or take them out (asked first) */
export function HostActions({ account, name, mic }: { account: string; name: string; mic: 'on' | 'off' | '' }) {
    const remove = async () => {
        if (await confirm(t('calls.meet.removeConfirm', { name }), { danger: true, ok: t('calls.meet.remove') })) await calls().host('remove', { account });
    };
    return (
        <>
            {mic === 'on' && <button type="button" className="call-mini has-words" onClick={act(() => calls().host('mute', { account }))} aria-label={t('calls.meet.muteName', { name })}>{t('calls.meet.muteThem')}</button>}
            <button type="button" className="call-mini has-words" onClick={act(remove)} aria-label={t('calls.meet.removeName', { name })}>{t('calls.meet.remove')}</button>
        </>
    );
}
