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
  - `backend/transfers/files.js`: downloads to disk with progress and resume; uploads in pieces from a file path.
  - updates (`electron-updater`, `/app/download/windows/`), tray, native notifications, unread badge. The installer's own
    signature is checked after the download and again right before it starts; after two starts that failed it is downloaded
    once more. A call that rings while the window is not in front has a notification with Answer and Decline (`app/ring.js`).
- **Window**: React + TypeScript bundled by esbuild (`frontend/` → `frontend/dist/`), strict CSP, talks to main
  only through `window.m3d` (preload, contextBridge). The bundle is an ES module split by screen (`app.js` plus `dist/c/`
  chunks); folders `app/` (start-up, router), `shared/` (lib, ui, i18n) and `features/<part>/`.
- **One app on the taskbar**: the app sets its AppUserModelID (`build.appId`) and passes it to Blender as
  `MODEL3D_APP_ID`; the Studio add-on (`taskbar.py`) sets it on Blender's process and windows, with the app's exe as the
  relaunch command, so Windows groups Studio under the app's icon instead of showing Blender as a second app.

## Website API used
- Sign-in: `POST /api/v1/auth/login {email,password}`, two-step `/api/v1/auth/two-factor`, email code
  `/api/v1/auth/code` → `/api/v1/auth/code/verify {verifyToken, code}`, join `/api/v1/auth/join {name,email,note}`
  (then account.status 'pending' until an admin approves), `/api/v1/auth/refresh {refreshToken}`, `/api/v1/auth/me`.
  A password to choose (`mustSetPassword`, or after "Forgot password?"): `GET` and `POST /account/password` with
  `X-M3D-Page: 1` {password, confirm, name?, current?}; the site keeps this sign-in and ends the ones on other devices.
- Chat: `/chat/api/conversations`, `/chat/api/c/:id/messages` (GET, POST text/cid; files as multipart),
  `/messages/:seq` (one message), `/read {readThroughSeq}` (only as far as the person has seen), `/messages/:seq/translate`,
  `/chat/api/unread`. Calls: `/chat/api/calls` and `/chat/api/calls/:id/…`. Notices: `/notices/api`, `POST /notices/api/read`.
- Tasks (taskers, org id = account.orgId): `page('/<org>/work')` (tabs: `/work`, `/work/fix`, `/work/review`,
  `/work/approved`, `/work/final`; one task: `/work/tasks/:id/row`) → `props.rows` (id, code, name, state, claim, zip, size, next, review notes, canAppeal…).
  Claim `POST /<org>/work/tasks/:id/claim`; download `GET /<org>/work/tasks/:id/download` (zip; repair zip for fix/review);
  upload: `POST /<org>/work/tasks/:id/uploads` form {packName, packSize, packModified, packHead (sha256 of first 1 MB)}
  → {id, received, chunk}; `PUT …/uploads/:id/pack?offset=N` raw bytes + `X-Piece-SHA256` → {received} (409 = resend from
  received); `POST …/uploads/:id/finish` → {state queued|checking|done|failed, ok, text}, asked again with
  `GET …/uploads/:id` until the check has ended. `ok` says whether the upload is good so far: `false` with `queued` is no refusal.
  Take back: `POST /<org>/work/tasks/:id/withdraw`.
- Review, two desks: `/reviewer` (the project's reviewers and admins) and `/team/review` (team leaders and team reviewers).
  The list and one shot as page data, `…/tasks/:id/lock`, `…/tasks/:id/decision`. A team leader's fix: `/team/review/tasks/:id/uploads`,
  the same pieces as above. The project's desk takes no fixes.
- Updates: `GET /api/v1/app/release?platform=windows&version=`; `platform=ybstudio` for a newer Ybtianke Studio.
