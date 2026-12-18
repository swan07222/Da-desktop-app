# Model3D desktop app

The Model3D platform as its own Windows app. It does **not** open the website's pages: it has its own window (React) and
works by calling the website's API, the same way the phone app does. Nothing runs locally as a server.

What it does:

- **Sign in** with a password or an email code (and the two-step code when the account has it on). **Join** from the app:
  name, email, a note for the admin, then the emailed code; the account then waits for approval and the app opens by itself
  once an admin approves it.
- **Chats**: the conversation list with unread counts, messages that arrive live, sending text and files, downloading files,
  images, translation.
- **Notices**: the site's notices, marked read when clicked.
- **Workbench** (taskers): the tabs To do / Needs fix / In review / Approved with counts, take or release a shot, download the
  ZIP to a folder you pick (resumes after a dropped connection), and upload the finished ZIP in resumable pieces (after a
  drop, choose the same file again and it carries on). The check's answer shows on the row.
- **Briefs** (team leads): the list and each brief with its files, feedback and sample upload.
- **Me**: account, language (中文 / English), notifications, start with Windows, server address, version and updates, sign out.
- **Tray**: closing the window keeps the app running for notifications. Unread count on the taskbar and tray.
- **Updates** from the website (no app store): checked at start, every 4 hours and from Me → Check for updates.

Only the screens the account's roles allow are shown.

## How it is built

- `src/main/` — the main process does all network calls (Node fetch and a WebSocket):
  - `api.js` — the website's API client: `X-M3D-Client: desktop/<version>` and `User-Agent: Model3D-Desktop/<version>`, no
    Origin and no cookies; tokens in JSON bodies; one refresh for all requests on a 401; pages as JSON (`X-M3D-Page: 1`).
  - `session-store.js` — the refresh token, encrypted with Windows (safeStorage) in the app's user data. The access token
    is kept in memory only.
  - `live.js` — the live socket (`/live/ws`, Bearer token): new messages, notices and workbench changes; reconnects by itself.
  - `pieces.js`, `files.js` — resumable uploads (the same protocol as the website's own upload pages) and downloads.
  - `channels.js`, `index.js` — the window, tray, notifications, updates, and the list of calls the window may make.
- `src/preload.js` — the window's only way out: `window.m3d.invoke(channel, …)` for the listed channels, and events.
- `src/renderer/` — the window: React 19 + TypeScript, bundled with esbuild into `src/renderer/dist` (not in git). Strict
  CSP: the window loads nothing from the network; it runs sandboxed with context isolation and no Node.
  The window is the app's own layout, not a copy of the website (there is no sync script any more):
  - signed out: the Studio home and Settings (`src/desk/StudioPage.tsx`, `SettingsPage.tsx`), sign-in as a modal;
  - signed in: a rail on the left (`src/areas/shell/Shell.tsx`) with Messages (`pages/chat.tsx`), Tasks
    (`pages/org-work.tsx`: Returned to fix, To do, Uploaded, Done, and the picked task on the right), Studio, Meetings
    (only when the site has them), Team now for leaders and admins (`desk/TeamNowPage.tsx`) and Settings;
  - every other website page opens in the browser ("Open website"); `src/core/router.ts` lists the pages drawn in the app;
  - styles: the website's colours and fonts (`css/base.css` and the page CSS copied from the site) plus `css/desk.css`.
  - `src/bridge.ts` names exactly the channels and events of `src/preload.js` (`test/bridge.test.js`); channels the
    window is ready for before the main process has them are `PendingChannel` / `PendingEvent` there.
- `src/main/updates/updates.js` — electron-updater (generic feed on the website) plus `GET /api/v1/app/release`.
- `src/main/app/settings.js` — the site address (built in, or entered on first start) and the app's settings.

`DESIGN.md` has the design notes and the list of website routes the app uses.

## Develop

```
npm install
npm start            # bundles the window (dev) and starts the app; asks for the site address on first start
npm test             # unit tests (API client, uploads, downloads, bridge) with stub fetch
npm run typecheck    # TypeScript check of the window
```

## Build and publish

```
node scripts/build.js https://<site address>
```

The address goes into `build/site.json` (not in git; never commit it). Without an address the existing `build/site.json`
is kept; with none at all the app asks on first start. The build bundles the window, then writes
`dist/Model3D-Setup-<version>.exe`, `latest.yml`, the `.blockmap` and `dist/win-unpacked/`. Copy the three files to the
server and publish them there (the site's `backend/scripts/app-release.js`):

```
node backend/scripts/app-release.js windows Model3D-Setup-1.0.0.exe --version 1.0.0 --zh "..." --en "..." --also latest.yml --also Model3D-Setup-1.0.0.exe.blockmap
```

Installed apps find it within 4 hours (or at once: Me → Check for updates). Raise `version` in package.json for every
release. `--min x.y.z` makes older apps update before going on.

Not signed yet: Windows SmartScreen warns on the first install ("More info" → "Run anyway"). A code-signing certificate
removes the warning. Use an https address once the site has a domain: sign-in and updates come from it.
