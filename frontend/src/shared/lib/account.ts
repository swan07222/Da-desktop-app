// An account without an email address is kept as <name>@login.local by the site: people see the name alone
export const shownAccount = (email: string) => email.replace(/@login\.local$/i, '');
