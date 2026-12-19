# Ybtianke desktop app

The Ybtianke platform as its own Windows app. It does **not** open the website's pages: it has its own window (React) and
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

- `src/main/` — the main process does all network calls (Node fetch and a WebSocket). `index.js` starts the app (window,
  tray, taskbar ID, crash log); the rest is in folders by job:
  - `net/` — `api.js` (the website's API client: `X-M3D-Client: desktop/<version>`, no Origin and no cookies, one refresh for
    all requests on a 401), `session-store.js` (the refresh token, encrypted with Windows safeStorage; the access token stays
    in memory) and `live.js` (the live socket `/live/ws`, reconnects by itself);
  - `app/` — settings, the list of window channels, the `app://` protocol, alerts and badge, start at sign-in, error reports;
  - `handlers/` — one file per group of window calls;
  - `transfers/` — resumable uploads (`pieces.js`, the website's own protocol), downloads (`files.js`) and the transfer queue;
  - `studio/` — sets up and opens Ybtianke Studio (Blender) and reads its results; Blender gets the app's taskbar ID
    (`MODEL3D_APP_ID`) so Studio's windows group with the app on the Windows taskbar;
  - `work/`, `team/`, `chat/` — tasks, team status and message caches; `updates/` — app and Studio updates;
    `shared/` — small helpers used by several folders.
- `src/preload.js` — the window's only way out: `window.m3d.invoke(channel, …)` for the listed channels, and events.
- `src/renderer/` — the window: React 19 + TypeScript, bundled by esbuild into `src/renderer/dist` (not in git) as an ES
  module: `app.js` starts the window and each screen's code loads in its own chunk (`dist/c/`) when first opened. Strict
  CSP: the window loads nothing from the network; it runs sandboxed with context isolation and no Node. `src/renderer/src/`:
  - `app/` — start-up (`Root.tsx`), the page host and router (`router.ts` lists the pages drawn in the app), offline state;
  - `shared/lib/` — the bridge to main, API calls, stores, hooks, live events, formatting; `shared/ui/` — buttons, forms,
    dialogs, menus, the transfers dock; `shared/i18n/` — texts and the `locales/` files;
  - `features/` — one folder per part of the app: `session` (sign-in), `shell` (the rail and top bar), `chat`, `calls`
    (meetings), `notices`, `tasks` (Returned to fix, To do, Uploaded, Done and the picked task), `studio`, `team`
    (Team now), `review` and `settings`. A feature uses `shared/` and its own files; it reaches other features only
    through their stores;
  - signed out: the Studio home and Settings, sign-in as a modal; signed in: the rail with Messages, Tasks, Studio,
    Meetings (when the site has them), Team now for leaders and admins, and Settings. Every other website page opens in
    the browser;
  - styles: the website's colours and fonts (`css/base.css` and page CSS copied from the site) plus `css/desk.css`;
  - `shared/lib/bridge.ts` names exactly the channels and events of `src/preload.js` (`test/bridge.test.js`).
- `src/main/updates/updates.js` — electron-updater (generic feed on the website) plus `GET /api/v1/app/release`.
- `src/main/app/settings.js` — the site address (built in, or entered on first start) and the app's settings.
- Development: `npm start`. Set `MODEL3D_USER_DATA` to another folder to run it beside the installed app (packaged builds
  ignore it).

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
`dist/Ybtianke-Setup-<version>.exe`, `latest.yml`, the `.blockmap` and `dist/win-unpacked/`. Copy the three files to the
server and publish them there (the site's `backend/scripts/app-release.js`):

```
node backend/scripts/app-release.js windows Ybtianke-Setup-1.0.0.exe --version 1.0.0 --zh "..." --en "..." --also latest.yml --also Ybtianke-Setup-1.0.0.exe.blockmap
```

Installed apps find it within 4 hours (or at once: Me → Check for updates). Raise `version` in package.json for every
release. `--min x.y.z` makes older apps update before going on.

Not signed yet: Windows SmartScreen warns on the first install ("More info" → "Run anyway"). A code-signing certificate
removes the warning. Use an https address once the site has a domain: sign-in and updates come from it.
