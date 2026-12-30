# Model3D desktop app: own UI (rewrite, 2026-12-17)

The user rejected the website shell: the app has its own screens and talks only to the website's API (the same database
behind it). No web view of site pages, no local server, never a direct database connection (credentials would ship in
every install).

## How it works
- **Main process (Node)** does every network call, so requests carry no Origin and count as the app
  (`X-M3D-Client: desktop/<version>`, user agent `Model3D-Desktop/<version>`):
  - `backend/net/api.js`: site address, tokens (refresh token encrypted with `safeStorage` in userData), single-flight refresh,
    `call(method, path, body)`, `page(path)` = GET with `X-M3D-Page: 1` (every site page answers its data as JSON).
  - `backend/net/live.js`: `ws` to `/live/ws` with `Authorization: Bearer`; events `{event, data}` to the window.
  - `backend/net/connect.js`: requests and the live socket go through the proxy Windows is set to, asked for with every new
    connection, and trust the certificates Windows trusts as well as Node's own. A proxy that does not answer: the site is
    tried directly.
  - `backend/transfers/files.js`: uploads in pieces from a file path; downloads to disk with progress and resume (`download.js`).
  - updates (`electron-updater`, `/app/download/windows/`), tray, native notifications, unread badge. The installer's own
    signature is checked after the download and again right before it starts; after two starts that failed it is downloaded
    once more. A call that rings while the window is not in front has a notification with Answer and Decline (`app/ring.js`).
- **Window**: React + TypeScript bundled by esbuild (`frontend/` → `frontend/dist/`), strict CSP, talks to main
  only through `window.m3d` (preload, contextBridge). The bundle is an ES module split by screen (`app.js` plus `dist/c/`
  chunks); folders `app/` (start-up, router), `shared/` (lib, ui, i18n) and `features/<part>/`.
- **One app on the taskbar**: the app sets its AppUserModelID (`build.appId`) and passes it to Blender as
  `MODEL3D_APP_ID`; the Studio add-on (`taskbar.py`) sets it on Blender's process and windows, with the app's exe as the
  relaunch command, so Windows groups Studio under the app's icon instead of showing Blender as a second app.

## Colours
Black, white and greys with a little blue, light and dark (`frontend/css/base.css`; checked by `test/theme.test.js`). `--c-act` is the main
button and unread numbers, with `--c-act-ink` on it. `--c-blue` is only for the line where you are (tab, rail, list), focus, progress bars
and `--c-review` (in review, waiting; text `--c-on-ink`); never a large area or a main button. `--c-selected` fills a selected row, menu item
or tab, with ordinary text. `--c-work` (light grey) is being worked on; ink is done. `--c-on-ink-act` marks what stands on an ink bubble
(ticks, voice, quote). Other colour is kept for meaning:
red a problem, orange a warning, green online. Festival art, stickers and the logo keep their own colours.

## Website API used
- Role switcher: every page's `shared.views` (two or more roles only) lists the views and what waits in each. The chosen one
  goes to the site as the cookie `m3d_view`, so the menu comes back for it; the app keeps the choice per account.
- Sign-in: `POST /api/v1/auth/login {email,password}` (`email` carries the account name), two-step `/api/v1/auth/two-factor`,
  new account `/api/v1/auth/join {account,name,password,note?}` (answers like a login), `/api/v1/auth/refresh {refreshToken}`,
  `/api/v1/auth/me`. An account in no team (`teamId` empty; not admin, reviewer or client) is led to Teams (`/desk/teams`) to join one.
  A password to choose (`mustSetPassword`): `GET` and `POST /account/password` with `X-M3D-Page: 1`
  {password, confirm, name?, current?}; the site keeps this sign-in and ends the ones on other devices.
- Chat: `/chat/api/conversations`, `/chat/api/c/:id/messages` (GET, POST text/cid; files as multipart),
  `/messages/:seq` (one message), `/read {readThroughSeq}` (only as far as the person has seen), `/messages/:seq/translate`,
  `POST /messages/:seq/delete` (gone for everyone in the chat; `mayDelete` on a message says who may, live event `change: 'delete'`),
  `/chat/api/unread`. Calls: `/chat/api/calls` and `/chat/api/calls/:id/…`. The newest notice, for a Windows notification: `/notices/api?limit=1`.
- Announcements: `page('/notices')`, `/notices/api/pending`, `POST /notices/:id/ack(.json)`, `/notices/:id/file/:n`. Briefs (team leaders):
  `page('/briefs')`, `page('/briefs/:id')`, `/feedback`, `/sample`. A project's guide: `page('/documents?production=')`,
  `POST /documents/guide/read`, `POST /documents/:id/read`, `/documents/:id/file?v=`.
- My deadlines in a group: `GET /<org>/work/api/v1/deadlines`.
- Tasks (taskers, org id = account.orgId): `page('/<org>/work')` (tabs: `/work`, `/work/fix`, `/work/review`,
  `/work/approved`, `/work/final`; one task: `/work/tasks/:id/row`) → `props.rows` (id, code, name, state, claim, zip, size, next, review notes, canAppeal…).
  Claim `POST /<org>/work/tasks/:id/claim`; download `GET /<org>/work/tasks/:id/download` (zip; repair zip for fix/review);
  upload: `POST /<org>/work/tasks/:id/uploads` form {packName, packSize, packModified, packHead (sha256 of first 1 MB)}
  → {id, received, chunk}; `PUT …/uploads/:id/pack?offset=N` raw bytes + `X-Piece-SHA256` → {received} (409 = resend from
  received); `POST …/uploads/:id/finish` → {state queued|checking|done|failed, ok, text}, asked again with
  `GET …/uploads/:id` until the check has ended. `ok` says whether the upload is good so far: `false` with `queued` is no refusal.
  Take back: `POST /<org>/work/tasks/:id/withdraw`.
- A general project's tasks: `page('/work?production=')`, `page('/work/items/:id')`, `POST /work/agree`, `/work/next`, `/work/my-hours`,
  `/work/items/:id/(claim|release|time|talk)`. Its files: `POST /work/uploads {into, name, size, modified}` → {id, received, chunk}, pieces
  `PUT /work/uploads/:id?offset=N`, then `POST /work/items/:id/(check|submit)` with the ids; `{job}` = still being checked, asked at
  `GET /work/jobs/:id`. A hand-in whose answer is lost is looked up on the task's page, never sent again by itself.
  Giving tasks out, reviewing them, delivering and a project's settings stay on the website.
- My plan `page('/plan')`, `POST /plan`. My pay `page('/earnings')`, `/earnings/statements/:id/download`; "Question about this amount" is
  `/chat/help?about=`. How one is paid, and other people's pay, stay on the website.
- A client: `page('/client')`, `page('/client/projects/:id')` with `/decision`, `/delivery[/unfinished|/abandoned]` and `/shots/:id/preview`;
  `page('/client/work?production=')` with `/client/work/:id/decide`, `/accept-all`, `/files`, `/delivery.zip`. A new request starts on the website.
- Review, two desks: `/reviewer` (the project's reviewers and admins) and `/team/review` (team leaders and team reviewers).
  The list and one shot as page data, `…/tasks/:id/lock`, `…/tasks/:id/decision`. A team leader's fix: `/team/review/tasks/:id/uploads`,
  the same pieces as above. The project's desk takes no fixes.
- Updates: `GET /api/v1/app/release?platform=windows&version=`; `platform=ybstudio` for a newer Ybtianke Studio.
- Teams, trials, first steps and Projects are the app's own pages (`/desk/teams|trials|start|hall`, `features/hub/`) on
  `/api/v1/teams`, `/api/v1/trials`, `/api/v1/onboarding` and `/api/v1/hall`; `POST /chat/api/find {account}` finds a person by account
  name. Chat cards (`msg.card`): `invite` / `request` / `hall`; the conversation type `board` is read-only.
