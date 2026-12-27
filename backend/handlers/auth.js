// @ts-check
'use strict';

// The window asks: auth.* (sign in, join, the account, sign out)

const { isActive } = require('../shared/shots');

module.exports = (ctx) => {
    const { api, studio, transferList, accountChanged, signedOut, str } = ctx;
    const signedIn = (out) => {
        if (out.account) accountChanged(out.account);
        return out;
    };
    return {
        'auth.resume': async () => {
            const out = await api.resume();
            if (out) accountChanged(out.account);
            return out;
        },
        'auth.login': async (email, password) => signedIn(await api.login(str(email, 200), str(password, 500))),
        'auth.twoFactor': async (pendingToken, code) => signedIn(await api.twoFactor(str(pendingToken, 2000), str(code, 20))),
        'auth.code': async (email) => api.codeStart(str(email, 200)),
        'auth.join': async (name, email, note) => api.join(str(name, 100), str(email, 200), str(note, 500)),
        'auth.resend': async (verifyToken) => api.codeResend(str(verifyToken, 2000)),
        'auth.verify': async (verifyToken, code) => signedIn(await api.codeVerify(str(verifyToken, 2000), str(code, 20))),
        'auth.me': async () => {
            const before = api.account();
            const a = await api.me();
            if (!before || before.status !== a.status || before.mustSetPassword !== a.mustSetPassword) accountChanged(a);
            return a;
        },
        /**
         * Before signing out: the shots of tasks in Studio not uploaded yet ({ notUploaded: [{ package, code, taskId, status }] })
         * and the transfers still running. Signing out never deletes a shot or its work
         */
        'auth.logoutCheck': () => ({
            notUploaded: studio.list().shots.filter((x) => x.site && !x.handedIn && x.status !== 'new' && x.status !== 'broken')
                .map((x) => ({ package: x.package, code: x.site.code, taskId: x.site.taskId, status: x.status })),
            transfers: transferList.list().filter((i) => isActive(i.state)).length
        }),
        /** The site's "choose a password" form: what it asks for ({ forced, askName, askCurrent, min, email }) */
        'auth.passwordForm': async () => api.passwordForm(),
        /** Set it ({ password, confirm, name?, current? }); a password the site does not take comes back in its words → the account */
        'auth.setPassword': async (o) => {
            const v = o && typeof o === 'object' ? o : {};
            await api.setPassword({ password: str(v.password, 500), confirm: str(v.confirm, 500), name: str(v.name, 100), current: str(v.current, 500) });
            const before = api.account();
            // (set, even when the site cannot be asked once more just now)
            const account = await api.me().catch((e) => { if (e.status === 401) throw e; return { ...before, mustSetPassword: false }; });
            accountChanged(account);
            return account;
        },
        'auth.logout': async () => {
            // the shot being reviewed is let go while this account may still say so (backend/team/decide.js)
            await ctx.leaveReview?.();
            const logout = api.logout();
            signedOut();
            await logout;
            return true;
        },
        /** May this account open the briefs (team leads)? The site's own page decides */
        'auth.canBriefs': async () => {
            try { await api.page('/briefs'); return true; } catch (e) { if (e.status === 403 || e.status === 404) return false; throw e; }
        },
    };
};
