'use strict';

// The app's connection to the site against a real one: npm run test:site. Local only: it needs the sibling website and
// MODEL3D_TEST_DATABASE_URL, as the website's own tests do (backend/tests/helpers/e2e-site.js makes the site and an empty database).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { createApi } = require('../backend/net/api');
const { version } = require('../package.json');

async function localSite(t) {
    const child = spawn(process.execPath, ['backend/tests/helpers/e2e-site.js', '--mobile'], { cwd: path.resolve(__dirname, '../../website'), stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    const closed = once(child, 'close');
    t.after(async () => { child.stdin.end(); await closed; });
    const [line] = await Promise.race([once(createInterface({ input: child.stdout }), 'line'), closed.then(() => { throw new Error('the test site did not start'); })]);
    const { base, password } = JSON.parse(line);
    /** An installed app of its own, nobody signed in */
    const app = () => {
        let kept = null;
        return createApi({ version, site: () => base, lang: () => 'en', fetch, store: { save: (v) => { kept = v; }, load: () => kept, clear: () => { kept = null; } } });
    };
    return { base, password, app };
}
const refusal = (status) => (e) => { assert.equal(e.status, status, e.message); return true; };

test('a new account: registered in the app, signed in again, and into a team', { timeout: 60e3 }, async (t) => {
    const { password, app } = await localSite(t);
    const mine = app();
    await assert.rejects(mine.join('desk_li', 'Li Desk', 'short', ''), refusal(400));
    await mine.join('desk_li', 'Li Desk', 'desk-pass-2026', 'hello');
    const { name, roles } = await mine.me();
    assert.deepEqual([name, roles], ['Li Desk', []]);
    await assert.rejects(app().join('DESK_LI', 'Another', 'desk-pass-2026', ''), refusal(409));
    await assert.rejects(app().login('desk_li', 'not-the-password'), refusal(400));
    const again = app();
    await again.login('Desk_Li', 'desk-pass-2026');
    // an admin makes them a tasker of the group: the next answer says so
    const boss = app();
    await boss.login('boss@x.test', password);
    const id = (await again.me()).id;
    assert.equal((await boss.form(`/admin/accounts/${id}/roles`, new URLSearchParams({ roles: 'tasker_online', org: 'scale-g1' }))).ok, true);
    const account = await again.me();
    assert.deepEqual([account.roles, account.orgId], [['tasker_online'], 'scale-g1']);
});

test('"Delete for me": the chat list shows the message before it, for this person only, on every device', { timeout: 60e3 }, async (t) => {
    const { password, app } = await localSite(t);
    const [boss, desk, other] = [app(), app(), app()];
    await boss.login('boss@x.test', password);
    await desk.login('scale-w1@x.test', password);
    await other.login('scale-w1@x.test', password);
    const { id } = await boss.post('/chat/api/direct', { with: 'scale-w1' });
    const send = async (text) => (await boss.post(`/chat/api/c/${id}/messages`, { text })).message.seq;
    await send('first');
    const last = await send('only a test');
    const shown = async (who) => (await who.get('/chat/api/conversations')).conversations.find((c) => c.id === id);
    assert.equal((await shown(desk)).last.text, 'only a test');
    await desk.post(`/chat/api/c/${id}/messages/remove`, { seqs: [last] });
    for (const who of [desk, other]) assert.deepEqual([(await shown(who)).last.text, (await shown(who)).unread], ['first', 1]);
    assert.equal((await shown(boss)).last.text, 'only a test', 'the other person keeps it');
    // for everybody, by who wrote it
    await boss.post(`/chat/api/c/${id}/messages/${last}/delete`, {});
    assert.equal((await shown(boss)).last.text, 'first');
});
