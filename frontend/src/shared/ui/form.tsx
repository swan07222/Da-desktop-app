import { createContext, useContext, useRef, useState, type FormHTMLAttributes, type ReactNode } from 'react';
import { visit } from '../../app/router';
import { errorText } from '../lib/errorText';
import { useFormDraft } from '../lib/formDraft';
import type { PageObject } from '../lib/types';
import { confirm, toast } from './overlay';

const Pending = createContext(false);
export const usePending = () => useContext(Pending);

type Props = Omit<FormHTMLAttributes<HTMLFormElement>, 'onSubmit'> & {
    action: string;
    children: ReactNode;
    /** asked before sending */
    confirm?: string;
    danger?: boolean;
    /** return false to stop; may change the data */
    before?: (data: FormData, form: HTMLFormElement) => boolean | void | Promise<boolean | void>;
    /** the page the server answered with */
    after?: (page: PageObject | null) => void;
    /** the site took it (its page came back without an error) */
    saved?: () => void;
    /** what is typed is kept under this name until the site takes it (shared/lib/formDraft) */
    draft?: string;
    /** stay where the page is scrolled to */
    keep?: boolean;
};

/**
 * A form sent without reloading. The server answers as it always did (a redirect, or the page again with an error) and
 * that page is shown. A clicked button's name / value is included; a button may carry its own data-confirm.
 */
export function Form({ action, method = 'post', encType, confirm: ask, danger, before, after, saved, draft = '', keep, children, ...rest }: Props) {
    const [pending, setPending] = useState(false);
    const ref = useRef<HTMLFormElement>(null);
    const busy = useRef(false);
    const drop = useFormDraft(ref, draft);

    async function submit(e: React.FormEvent<HTMLFormElement>) {
        e.preventDefault();
        e.stopPropagation();
        if (busy.current) return;
        const form = ref.current!;
        const by = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        const data = new FormData(form, by ?? undefined);
        // older browsers ignore the submitter argument
        if (by?.name && !by.disabled && !data.has(by.name)) data.append(by.name, by.value);
        const text = by?.dataset.confirm || ask;
        busy.current = true;
        try {
            if (text && !(await confirm(text, { ok: by?.textContent?.trim(), danger: danger || /(^|\s)(is-danger|btn-danger|danger|bad|is-bad)(\s|$)/.test(by?.className || '') }))) return;
            if (before && (await before(data, form)) === false) return;
            setPending(true);
            const how = (by?.getAttribute('formmethod') || method).toLowerCase();
            const to = by?.getAttribute('formaction') || action;
            let page: PageObject | null;
            if (how === 'get') {
                const u = new URL(to, location.href);
                u.search = new URLSearchParams([...data].filter(([, v]) => typeof v === 'string' && v !== '') as [string, string][]).toString();
                page = await visit(u.href);
            } else {
                const multipart = encType === 'multipart/form-data' || [...data.values()].some((v) => v instanceof File && v.size > 0);
                const body = multipart ? data : new URLSearchParams([...data].filter(([, v]) => typeof v === 'string') as [string, string][]);
                page = await visit(to, { method: 'POST', body, keep });
            }
            if (page && page.page !== 'error' && !page.props.error) { drop(); saved?.(); }
            after?.(page);
        } catch (err) {
            toast.error(errorText(err));
        } finally {
            busy.current = false;
            setPending(false);
        }
    }
    return (
        <Pending.Provider value={pending}>
            <form {...rest} ref={ref} action={action} method={method} encType={encType} aria-busy={pending || undefined} onSubmit={submit}>{children}</form>
        </Pending.Provider>
    );
}

/** A submit button that cannot be pressed twice. */
export function Submit({ children, disabled, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
    const pending = usePending();
    return <button type="submit" {...rest} disabled={disabled || pending}>{children}</button>;
}

/** What the server says after an action: a short note, or an error that stays on the page. */
export function ErrorBox({ text, className = 'ac-error' }: { text?: string | null; className?: string }) {
    if (!text) return null;
    return <div className={className} role="alert">{text}</div>;
}
