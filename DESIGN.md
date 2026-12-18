# Model3D desktop app: own UI (rewrite, 2026-12-17)

The user rejected the website shell: the app has its own screens and talks only to the website's API (the same database
behind it). No web view of site pages, no local server, never a direct database connection (credentials would ship in
every install).

## How it works
- **Main process (Node)** does every network call, so requests carry no Origin and count as the app
  (`X-M3D-Client: desktop/<version>`, user agent `Model3D-Desktop/<version>`):
  - `src/main/net/api.js`: site address, tokens (refresh token encrypted with `safeStorage` in userData), single-flight refresh,
    `call(method, path, body)`, `page(path)` = GET with `X-M3D-Page: 1` (every site page answers its data as JSON).
  - `src/main/net/live.js`: `ws` to `/live/ws` with `Authorization: Bearer`; events `{event, data}` to the window.
  - `src/main/transfers/files.js`: downloads to disk with progress and resume; uploads in pieces from a file path.
  - updates (`electron-updater`, `/app/download/windows/`), tray, native notifications, unread badge.
- **Window**: React + TypeScript bundled by esbuild (`src/renderer/` → `src/renderer/dist/`), strict CSP, talks to main
  only through `window.m3d` (preload, contextBridge). The bundle is an ES module split by screen (`app.js` plus `dist/c/`
  chunks); folders `app/` (start-up, router), `shared/` (lib, ui, i18n) and `features/<part>/`.
- **One app on the taskbar**: the app sets its AppUserModelID (`build.appId`) and passes it to Blender as
  `MODEL3D_APP_ID`; the Studio add-on (`taskbar.py`) sets it on Blender's process and windows, with the app's exe as the
  relaunch command, so Windows groups Studio under the app's icon instead of showing Blender as a second app.

## Website API used
- Sign-in: `POST /api/v1/auth/login {email,password}`, two-step `/api/v1/auth/two-factor`, email code
  `/api/v1/auth/code` → `/api/v1/auth/code/verify {verifyToken, code}`, join `/api/v1/auth/join {name,email,note}`
  (then account.status 'pending' until an admin approves), `/api/v1/auth/refresh {refreshToken}`, `/api/v1/auth/me`.
- Chat: `/chat/api/conversations`, `/chat/api/c/:id/messages` (GET, POST text/cid; files as multipart), `/read`,
  `/messages/:seq/translate`, `/chat/api/unread`. Notices: `/notices/api`, `POST /notices/api/read`.
- Tasks (taskers, org id = account.orgId): `page('/<org>/work')` (tabs: `/work`, `/work/fix`, `/work/review`,
  `/work/approved`) → `props.rows` (id, code, name, state, claim, zip, size, next, review notes, canAppeal…).
  Claim `POST /<org>/work/tasks/:id/claim`; download `GET /<org>/work/tasks/:id/download` (zip; repair zip for fix/review);
  upload: `POST /<org>/work/tasks/:id/uploads` form {packName, packSize, packModified, packHead (sha256 of first 1 MB)}
  → {id, received, chunk}; `PUT …/uploads/:id/pack?offset=N` raw bytes + `X-Piece-SHA256` → {received} (409 = resend from
  received); `POST …/uploads/:id/finish` → {state queued|checking|done, ok, text}.
- Briefs (team leads): `page('/briefs')`, `page('/briefs/:id')`, `POST /briefs/:id/feedback`, `POST /briefs/:id/sample`.
- Updates: `GET /api/v1/app/release?platform=windows&version=`.
