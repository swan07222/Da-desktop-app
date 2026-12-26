# Ybtianke desktop app

The Ybtianke platform as its own Windows app. It does **not** open the website's pages: it has its own window (React) and
works by calling the website's API, the same way the phone app does. Nothing runs locally as a server.

What it does:

- **Sign in** with a password or an email code (and the two-step code when the account has it on), or ask to **Join**
  (an administrator approves the account).
- **Chats**: the conversation list with unread counts, messages that arrive live, sending text and files, downloading files,
  images, translation.
- **Notices**: the site's notices, marked read when clicked.
- **Workbench** (taskers): the tabs To do / Needs fix / In review / Approved with counts, take or release a shot, download the
  ZIP to a folder you pick (resumes after a dropped connection), and upload the finished ZIP in resumable pieces (after a
  drop, choose the same file again and it carries on). The check's answer shows on the row.
- **Transfers**: pause or resume task ZIPs and downloads in the panel. Settings shows the last week of transfer history for
  the signed-in account. Advanced settings controls simultaneous transfers (1–4, default 2). After a restart, standard downloads
  resume on the same site and account. Interrupted task uploads require confirmation or a fresh file selection.
- **Briefs** (team leads): the list and each brief with its files, feedback and sample upload.
- **Settings**: account, language (中文 / English), notifications, start with Windows, server address, version and updates,
  sign out.
- **Tray**: closing the window keeps the app running for notifications. Unread count on the taskbar and tray.
- **Updates** from the website (no app store): checked at start, every 4 hours and from Settings → Check for updates.

Only the screens the account's roles allow are shown.

## How it is built

- `backend/` — the main process does all network calls (Node fetch and a WebSocket). `index.js` starts the app, shares
  what the parts use (`ctx`) and answers the window's calls; the rest is in folders by job:
  - `net/` — `api.js` (the website's API client: `X-M3D-Client: desktop/<version>`, no Origin, only the language cookie, one refresh for
    concurrent requests on a 401), response handling in `response.js`, `session-store.js` (the refresh token, encrypted with Windows safeStorage; the access token stays
    in memory) and `live.js` (the live socket `/live/ws`, reconnects by itself);
  - `app/` — the window (`window.js`), the tray, whether the site is reached (`connection.js`), crash handling, settings, the list of window channels, the `app://` protocol, alerts and badge, start at sign-in, error reports;
  - `handlers/` — one file per group of window calls;
  - `transfers/` — resumable uploads (`pieces.js`, the website's own protocol), downloads (`files.js`), the transfer queue and `track.js` (a download shown as a transfer);
  - `studio/` — sets up and opens Ybtianke Studio (Blender) and reads its results; Blender gets the app's taskbar ID
    (`MODEL3D_APP_ID`) so Studio's windows group with the app on the Windows taskbar. `studio.js` sets Studio up and keeps its state, `shotlist.js` keeps the shot list, `launch.js`
    opens and closes Studio, `siteupdate.js` updates it from the website; `python.js` runs Studio's own Python, `now.js` follows what Studio writes, `addshots.js` copies shots in;
  - `work/`, `team/`, `chat/` — tasks (`work/tostudio.js`: download into Studio), team status and message caches; `updates/` — app and Studio updates;
    `shared/` — small helpers used by several folders (`fsutil.js`: is it a file, a folder, a link; a file's sha256).
- `backend/preload.js` — the window's only way out: `window.m3d.invoke(channel, …)` for the listed channels, and events.
- `frontend/` — the window: React 19 + TypeScript, bundled by esbuild into `frontend/dist` (not in git) as an ES
  module: `app.js` starts the window holds the screens; the heavy parts (calls, GIFs, language files) load on demand from `dist/c/`. Strict
  CSP: the window loads nothing from the network; it runs sandboxed with context isolation and no Node. `frontend/src/`:
  - `app/` — start-up (`Root.tsx`), the page host and router (`router.ts` lists the pages drawn in the app), offline state;
  - `shared/lib/` — the bridge to main, API calls, stores, hooks, live events, formatting; `shared/ui/` — buttons, forms,
    dialogs, menus, the transfers dock; `shared/i18n/` — texts and the `locales/` files;
  - `features/` — one folder per part of the app: `session` (sign-in), `shell` (the rail and top bar), `chat`, `calls`
    (meetings), `notices`, `tasks` (Returned to fix, To do, Uploaded, Done and the picked task), `studio`, `team`
    (Team now), `review` and `settings`. The chat's state is split by concern (`state.ts`,
    `conversations.ts`, `drafts.ts`, `sending.ts`, …) and the screens take all of it from `chat/store.ts`. Directory lookups live in
    `chat/people.ts` and message submission in `chat/submitMessage.ts`.
    Other features can load the directory independently of the chat dialogs;
  - signed out: Sign in or Join, with offline Studio and Settings available directly; signed in: the rail with Messages, Tasks, Studio,
    Meetings (when the site has them), Team now for leaders and admins, and Settings. Every other website page opens in
    the browser;
  - styles: the website's colours and fonts (`css/base.css` and page CSS copied from the site, with the
    rules no screen of the app uses taken out: a sheet copied again from the site brings them back) plus `css/desk.css`;
  - `shared/lib/bridge.ts` names exactly the channels and events of `backend/preload.js` (`test/bridge.test.js`).
- `backend/updates/updates.js` — electron-updater (generic feed on the website) plus `GET /api/v1/app/release`.
- `backend/app/settings.js` — the site address (built in, or entered on first start) and the app's settings.
- Development: `npm start`. Set `MODEL3D_USER_DATA` to another folder to run it beside the installed app (packaged builds
  ignore it).

`DESIGN.md` has the design notes and the list of website routes the app uses. `MERGE.md` describes how the app and
Ybtianke Studio work together (files only, offline and signed-in modes, live status).

Other folders:

- `scripts/`: build and release (`build.js`, `builder.js`, `release.ps1`, `sign-release.js`, `verify-release.js`,
  `verify-publisher.ps1`, `check-upgrade.js`), checks (`smoke.js`, `benchmark.js`), `studio-dir.js` (finds the Studio
  repository) and the two art generators below. `scripts/trials/` holds the website and Windows installation trials.
- `build/`: installer icons, bitmaps and `installer.nsh`.
- `test/`: desktop tests (`node --test`).
- `docs/`: the [support guide for team leaders](docs/support-guide.md), trial instructions and results, and dated reviews.

## Local storage

The Electron main process uses the built-in `node:sqlite` module. The installed Windows app keeps
`desktop.sqlite` in its user data folder, normally `%APPDATA%\Ybtianke`. The `settings` table holds one JSON
value per key, including preferences, pins, pending downloads and transfer history. The website API still
provides accounts, tasks and messages.

On first start the app imports `settings.json` in a transaction and leaves the original as a backup. Once
imported, edits to that file have no effect. When the matching account opens chats, the app migrates
`chat-cache.bin` and removes it after the database commit. The `chat_cache` table holds the conversation list
and up to 100 messages per thread for up to 200 threads. Electron safeStorage encrypts each row's contents.
Without encryption the chat cache stays in memory. Signing out clears the cache. The encrypted sign-in stays
in `session.bin`. Downloaded files and Studio projects stay in their existing folders.

## Develop

Use Node.js 24.15.0 or a later 24.x release with npm on Windows for the packaging toolchain.
Run the commands from the repository root. A fresh checkout can run
the desktop without a Studio bundle. Ybtianke Studio has its own repository,
[Da-ybstudio](https://github.com/swan07222/Da-ybstudio): clone it next to this one (or set `YBSTUDIO_DIR`), and see its
guide before building it.

```powershell
npm.cmd ci
npm.cmd start
```

For isolated development, set `MODEL3D_USER_DATA` and `MODEL3D_DOCUMENTS` in the shell before starting.
The installed app ignores those overrides. [Example settings](.env.example) lists the optional environment
variables. The scripts read the process environment directly. They do not automatically load `.env`.

```powershell
python -m pip install ruff==0.15.1
npm.cmd run check                # type checks, renderer build, desktop tests, Python lint and format checks
npm.cmd run smoke                # source Electron app, disposable profiles in both languages
npm.cmd run typecheck            # strict renderer TS and checked main, preload and script JS
npm.cmd run build:renderer       # production bundle
npm.cmd test                     # desktop tests, including temporary databases and loopback servers
npm.cmd run benchmark            # synthetic conversation sorting and Studio directory scans
npm.cmd audit --omit=dev         # installed runtime dependency advisories
npm.cmd audit                    # include development and packaging tools
```

Keep desktop IPC names synchronized across main, preload and the renderer bridge. Use four spaces,
single quotes and explicit error paths. Keep Node services independent of Electron where practical.
Capture the session before asynchronous file or account work and check it before publishing a result.
Run `ruff format .` for Python. Commit source files and the lockfile together when changing dependencies.
The [engineering report](docs/engineering-audit.md) records an earlier audit and its validation scope.

The installer pictures and the chat's GIF pack are generated and committed. Run these only after changing their
drawings (both need Pillow; the installer art also needs the Windows fonts):

```powershell
python scripts/installer-art.py   # build/*.bmp
python scripts/chat-art.py        # frontend/src/features/chat/gifs.json; an extra path writes a second copy
```

## Windows release

The previous installer and feed stay in `dist`. The release script builds in `dist/candidate` and never publishes. Ybtianke Studio is not part of the desktop installer: build and publish its own installer from its repository.

Use a trusted Windows code-signing certificate. Set `MODEL3D_CERT_THUMBPRINT` for a certificate in the Windows store, or configure `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` for a PFX. Set `MODEL3D_PUBLISHER` to the certificate's publisher name. Keep credentials outside the repository. The separate Ed25519 update key is read from `../private/app-signing/release-key.secret.pem` or the path in `YBTIANKE_RELEASE_KEY`.

```powershell
npm.cmd run release -- -Site https://ybtianke.com -Percent 10
```

The rollout share defaults to 10%. The upgrade check compares the candidate with the newest older release kept under `dist`; use `-Previous <folder>` to name another.

Without a Windows certificate, add `-Unsigned`. Installed apps still accept only an update signed with the Ed25519 release key, but Windows SmartScreen warns people who install the app for the first time and names no publisher. `-CheckCandidate -Unsigned` checks such a candidate. Use a certificate before a wide rollout.

Installed apps trust only the public keys in `backend/updates/signature.js`. Keep an offline copy of the release key: if it is lost, no installed app can be updated. To add a second key, ship its public half in `TRUSTED` one release before the first update signed with it.

Unless `-Unsigned` is given, the release command and standalone update signer require trusted Authenticode signatures from the same certificate on the installer and the adjacent `win-unpacked/Ybtianke.exe`. Both are checked before the updater key is read. If configured, `MODEL3D_CERT_THUMBPRINT` must match. A change to the installer, including a new Windows signature, requires regenerating the feed metadata, block map, detached signature and signed publisher proof. Stage `<installer>.publisher.json` beside the installer, its `.sig`, its `.blockmap` and `latest.yml`. The website verifies the proof on publication, promotion and rollback.

## Candidate checks

For an existing candidate with a detached updater signature, run the checks below. `-CheckCandidate` fails if either binary lacks a trusted publisher signature. The website trial requires two publisher-verified releases, the sibling checkout, Node 26 and PostgreSQL 16. It uses disposable local data. It does not contact a remote staging site.

```powershell
npm.cmd run release -- -CheckCandidate
pwsh -NoProfile -File scripts/trials/site-trial.ps1 -Suite release
```

For a Windows installation trial, close the desktop app and run the following from an elevated shell on a test PC. The script creates an expiring non-administrator account, verifies both releases, installs the old version, upgrades, rolls back, uninstalls and removes the account and its profile. The log goes to `dist/candidate/windows-install.log`. Use `-CleanCandidateOnly` to test a direct clean install and uninstall of the candidate in a fresh account. Its log goes to `dist/candidate/windows-clean-install.log`.

```powershell
powershell.exe -NoProfile -File scripts/trials/windows-install-trial.ps1
```

Before public rollout, repeat the signed feed checks on the designated staging host and validate a clean install, upgrade and rollback of the final publisher-signed bytes. On the server, use `backend/scripts/app-release.js windows` with the installer and matching `--version`, `--sig`, `--also latest.yml`, `--also <installer>.blockmap`, `--percent` and release notes. The server supports `--set-percent` and `--pull <version>`. See [multi-user tests](docs/site-trials.md) for the other suites.
