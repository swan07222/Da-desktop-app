import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../i18n/i18n';

/** What a person would lose: a field they typed in or picked (search boxes and video sliders are not) */
const isWork = (el: EventTarget) => el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
    || (el instanceof HTMLInputElement && el.type !== 'search' && el.type !== 'range' && !el.closest('[data-no-dirty]'));

/**
 * Native <dialog>: focus stays inside, Esc and a click outside close it. Shown while rendered.
 * Once something in it was typed or picked, a click outside does nothing and Esc asks first (✕ and Cancel still close at once).
 */
export function Dialog({ onClose, className = '', label, labelledBy, children, modal = true }: { onClose: () => void; className?: string; label?: string; labelledBy?: string; children: ReactNode; modal?: boolean }) {
    const ref = useRef<HTMLDialogElement>(null);
    // a press that began inside (selecting text) and ended outside is not a click outside
    const pressed = useRef(false);
    const dirty = useRef(false);
    const asking = useRef(false);
    const dismiss = () => {
        if (!dirty.current) return onClose();
        if (asking.current) return;
        asking.current = true;
        void confirm(t('ui.overlay.discardTyped'), { ok: t('ui.overlay.discard'), danger: true }).then((yes) => {
            asking.current = false;
            if (yes) onClose();
        });
    };
    useEffect(() => {
        const d = ref.current!;
        if (!d.open) { if (modal) d.showModal(); else d.show(); }
        // React's autoFocus runs while the dialog is still closed (no effect), and opening it focuses the first button:
        // a field marked data-autofocus gets the cursor instead
        d.querySelector<HTMLElement>('[data-autofocus]')?.focus();
        return () => d.close();
    }, [modal]);
    return (
        // biome-ignore lint/a11y/useKeyWithClickEvents: a click on the backdrop closes; Esc does it with the keyboard
        <dialog ref={ref} className={className} aria-label={label} aria-labelledby={labelledBy}
            onInput={(e) => { if (isWork(e.target)) dirty.current = true; }}
            onCancel={(e) => { e.preventDefault(); if (e.target === ref.current) dismiss(); }}
            // a second Esc in a row may close it without asking (onCancel): it must not stay "open" unseen
            onClose={(e) => {
                if (e.target !== ref.current || ref.current.open) return;
                if (!dirty.current) return onClose();
                // there is something to lose: bring it back and ask
                if (modal) ref.current.showModal(); else ref.current.show();
                dismiss();
            }}
            onPointerDown={(e) => { pressed.current = e.target === ref.current; }}
            onClick={(e) => { if (e.target === ref.current && pressed.current && !dirty.current) onClose(); }}>
            {children}
        </dialog>
    );
}

/**
 * A modal window with a title bar and a close button, drawn over the page (on document.body, so a table cell or a sticky bar
 * cannot clip it). Esc, a click outside and ✕ close it. Wide content scrolls inside it.
 */
export function Modal({ title, onClose, className = '', wide = false, children }: { title: ReactNode; onClose: () => void; className?: string; wide?: boolean; children: ReactNode }) {
    const id = useRef(`m3d-modal-${Math.random().toString(36).slice(2, 8)}`).current;
    return createPortal(
        <Dialog className={['m3d-modal', wide && 'is-wide', className].filter(Boolean).join(' ')} onClose={onClose} labelledBy={id}>
            <header className="m3d-modal-head">
                <strong id={id} className="m3d-modal-title">{title}</strong>
                <button type="button" className="btn btn-quiet btn-small btn-icon" aria-label={t('common.close')} title={t('common.close')} onClick={onClose}><span className="ic ic-x" aria-hidden="true" /></button>
            </header>
            <div className="m3d-modal-body">{children}</div>
        </Dialog>,
        document.body
    );
}

// ---------- confirm: if (await confirm('…')) …
type Ask = { text: string; ok?: string; cancel?: string; danger?: boolean; done: (yes: boolean) => void };
const refuse = (a: Ask) => a.done(false);
let ask: (a: Ask) => void = refuse;
export const confirm = (text: string, o: { ok?: string; cancel?: string; danger?: boolean } = {}) => new Promise<boolean>((done) => ask({ text, ...o, done }));

export function ConfirmHost() {
    const [q, set] = useState<Ask | null>(null);
    const no = useRef<HTMLButtonElement>(null);
    const open = useRef<Ask | null>(null);
    useEffect(() => {
        ask = (a) => { if (open.current) { a.done(false); return; } open.current = a; set(a); };
        return () => { ask = refuse; open.current?.done(false); open.current = null; };
    }, []);
    useEffect(() => { if (q) no.current?.focus(); }, [q]);
    if (!q) return null;
    const end = (yes: boolean) => { open.current = null; set(null); q.done(yes); };
    return (
        <Dialog className="m3d-confirm" onClose={() => end(false)} label={q.text}>
            <p>{q.text}</p>
            <div className="m3d-confirm-btns">
                <button type="button" className={`btn ${q.danger ? 'btn-danger' : 'btn-primary'}`} onClick={() => end(true)}>{q.ok || t('ui.overlay.continue')}</button>
                <button type="button" className="btn" ref={no} onClick={() => end(false)}>{q.cancel || t('common.cancel')}</button>
            </div>
        </Dialog>
    );
}

// ---------- toast('Saved') ; toast.error(…)
type Note = { id: number; text: ReactNode; action?: ReactNode; bad?: boolean };
let show: (n: Omit<Note, 'id'>) => void = () => {};
export function toast(text: ReactNode, action?: ReactNode) { if (text) show({ text, action }); }
toast.error = (text: ReactNode) => { if (text) show({ text, bad: true }); };

function Toast({ note, onDone }: { note: Note; onDone: () => void }) {
    // held open while the pointer is on it or focus is in it (keyboard users tabbing to its button or link)
    const [over, setOver] = useState(false);
    const [focused, setFocused] = useState(false);
    const done = useRef(onDone);
    done.current = onDone;
    useEffect(() => {
        if (over || focused) return;
        // errors stay long enough to be read on a phone (no hover to hold them) and found by keyboard; close with ×
        const t = setTimeout(() => done.current(), note.bad ? 20000 : note.action ? 10000 : 5000);
        return () => clearTimeout(t);
    }, [over, focused, note]);
    return (
        // an error is read out at once (role="alert"); other notes wait their turn in the stack's polite region
        // biome-ignore lint/a11y/noStaticElementInteractions: hovering keeps the note up longer (focus does the same for the keyboard)
        <div className={`toast${note.bad ? ' is-bad' : ''}`} role={note.bad ? 'alert' : undefined}
            onMouseEnter={() => setOver(true)} onMouseLeave={() => setOver(false)}
            onFocus={() => setFocused(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false); }}>
            <span>{note.text}</span>
            {note.action}
            <button type="button" className="toast-close" aria-label={t('common.close')} onClick={onDone}><span className="ic ic-x" aria-hidden="true" /></button>
        </div>
    );
}
/** The open modal <dialog> on top, if any: everything outside it is drawn below its backdrop and made inert */
function topModal(): HTMLDialogElement | null {
    try { return [...document.querySelectorAll('dialog')].filter((d) => d.matches(':modal')).pop() ?? null; } catch { return null; }
}

export function ToastHost() {
    const [list, set] = useState<Note[]>([]);
    const id = useRef(0);
    // While a modal dialog is open the stack is drawn inside it: elsewhere a toast (a form in the dialog that failed) would sit
    // under the backdrop, unseen and out of reach. Back in the page once that dialog closes.
    const [host, setHost] = useState<HTMLDialogElement | null>(null);
    useEffect(() => { show = (n) => { setHost(topModal()); set((l) => [...l.slice(-3), { ...n, id: (id.current += 1) }]); }; }, []);
    useEffect(() => {
        if (!host) return;
        const back = () => setHost(topModal());
        host.addEventListener('close', back);
        return () => host.removeEventListener('close', back);
    }, [host]);
    const stack = (
        <div className="toast-stack" role="status" aria-live="polite">
            {list.map((n) => <Toast key={n.id} note={n} onDone={() => set((l) => l.filter((x) => x.id !== n.id))} />)}
        </div>
    );
    return host && host.isConnected && list.length ? createPortal(stack, host) : stack;
}

/** A press inside a dialog that the pop-up is not part of (the confirm it asked for): not a click outside it */
export const inOtherDialog = (target: EventTarget | null, box: Element | null) => {
    const d = target instanceof Element ? target.closest('dialog') : null;
    return Boolean(d && box && !d.contains(box));
};

// ---------- a <details> that closes on a click outside or Esc; only one is open at a time
export function Menu({ className = '', summary, summaryClass, label, title, children }: {
    className?: string; summary: ReactNode; summaryClass?: string; label?: string; title?: string; children: ReactNode | ((close: () => void) => ReactNode);
}) {
    const ref = useRef<HTMLDetailsElement>(null);
    const [open, setOpen] = useState(false);
    useEffect(() => {
        if (!open) return;
        const out = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !inOtherDialog(e.target, ref.current)) setOpen(false); };
        const key = (e: KeyboardEvent) => {
            // Esc on a question asked from this menu answers the question; the menu (and what was typed in it) stays
            if (e.key !== 'Escape' || document.querySelector('dialog.m3d-confirm')) return;
            setOpen(false);
            ref.current?.querySelector('summary')?.focus();
        };
        document.addEventListener('click', out, true);
        document.addEventListener('keydown', key);
        ref.current?.querySelector<HTMLElement>('select, input:not([type=hidden])')?.focus();
        return () => { document.removeEventListener('click', out, true); document.removeEventListener('keydown', key); };
    }, [open]);
    // near the bottom of the window the menu opens upward, when there is room above
    const [up, setUp] = useState(false);
    // the menu hangs to the left of its button; one near the left edge (a phone, a narrow column) would run off screen, or under
    // the fixed sidebar (a 1024 px window): it hangs right then
    const [right, setRight] = useState(false);
    useLayoutEffect(() => {
        const head = ref.current?.querySelector('summary');
        const list = ref.current?.querySelector(':scope > summary + *');
        if (!open || !head || !list) { setUp(false); setRight(false); return; }
        const need = list.getBoundingClientRect().height + 8;
        const wide = list.getBoundingClientRect().width;
        const box = head.getBoundingClientRect();
        setUp(need > innerHeight - box.bottom && box.top > need);
        const side = document.querySelector('.sb');
        const edge = side && getComputedStyle(side).position === 'fixed' ? Math.max(0, side.getBoundingClientRect().right) : 0;
        setRight(box.right - wide < edge + 8 && box.left + wide <= innerWidth - 8);
    }, [open]);
    return (
        <details ref={ref} className={[className, up && 'opens-up', right && 'opens-right'].filter(Boolean).join(' ')} open={open}>
            {/* biome-ignore lint/a11y/noStaticElementInteractions: <summary> is a native control (Enter and Space open it); the click is handled to keep the open state in React */}
            <summary className={summaryClass} aria-label={label} title={title} onClick={(e) => { e.preventDefault(); setOpen(!open); }}>{summary}</summary>
            {open && (typeof children === 'function' ? children(() => setOpen(false)) : children)}
        </details>
    );
}

/** Marked frames open large on the same page. */
export function MarkImage({ src, alt, children }: { src: string; alt: string; children: ReactNode }) {
    const [open, setOpen] = useState(false);
    return (
        <>
            <a className="rm-img" href={src} data-native onClick={(e) => { e.preventDefault(); setOpen(true); }}>{children}</a>
            {open && createPortal(
                <Dialog className="rm-modal" onClose={() => setOpen(false)} label={alt}>
                    <header className="rm-modal-head"><strong className="rm-modal-title">{alt}</strong><button type="button" className="btn btn-quiet btn-small btn-icon" aria-label={t('common.close')} title={t('common.close')} onClick={() => setOpen(false)}><span className="ic ic-x" aria-hidden="true" /></button></header>
                    <img className="rm-modal-image" src={src} alt={alt} />
                </Dialog>, document.body)}
        </>
    );
}
