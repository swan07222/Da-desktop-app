# Ybtianke desktop app

The Ybtianke platform as its own Windows app. It does **not** open the website's pages: it has its own window (React) and
works by calling the website's API, the same way the phone app does. Nothing runs locally as a server.

What it does:

- **Sign in** with an account name and password (and the two-step code when the account has it on), or **Create account**
  (signs in at once; without a team it is asked to join one, under Teams). "Forgot password?" points to an admin or the
  website's reset page. An account that has to choose a password does it in the app.
- **Chats**: the conversation list with unread counts, messages that arrive live, text, files, images, voice messages and
  translation. A message that could not be sent stays in its chat with the reason and Try again, Edit and Discard. The
  chats saved on this PC also open without a connection.
- **Calls and meetings**: voice calls with captions and screen sharing. A call that rings while the window is not in front
  shows a Windows notification with Answer and Decline.
- **Teams**: find a team and ask to join, answer invitations; leaders answer join requests, invite by account name, give
  back claims, set reviewers and remove members. Admins create teams on the website.
- **Trials**: one's own trial clip (into Studio or as a ZIP); leaders release, withdraw and end their members' trials.
- **First steps** (newcomers): the site's checklist, each step opening after the one before.
- **Projects**: the posts, answering (can do / question / not for me), attachments; clients post and edit.
  In chats, team invitations and join requests are cards, and the 项目发布 channel is read-only. A leader invites
  someone to a team from the menu of the chat with them.
- **Finding people**: the field above the chats finds teams and people by name, and one person by exact account name. A press
  opens the chat with them, also the first time. New group is a button of the rail.
- **Icons and GIFs** in chat: the picker shows the site's set. A picked icon goes into the text, a GIF is sent at once. One icon or a
  GIF sent alone shows large, without a bubble.
- **Notifications**: a Windows notification of the site opens the page it is about. Announcements are in the account menu.
- **Tasks** (taskers): the tabs Returned, To do, Uploaded, Approved and Client approved, with counts. Take downloads the shot
  into Studio. Fix opens a returned shot there with the reviewer's notes and marked frames. Upload sends the ZIP that passed
  Studio's check, in resumable pieces, and the site's own check answers on the row.
- **Review** (team leaders, reviewers and admins): the uploads that wait, the comparison video frame by frame, frames to mark,
  and the decision: approve, or return with reasons and a note. An upload can be opened in Studio too, and a team leader can
  fix one there and hand it in.
- **A general project's tasks**: mine and the ones free to take, handing files in (they keep uploading while other screens are open),
  the reviews with their marks, questions, more time, giving a task back. With work groups too, each place is a tab above Tasks.
- **My plan** and **My earnings**: in the menu under your initials.
- **My projects** (clients): progress, deliveries to watch and download, signing off or asking for changes, and sending files.
- **Studio**: the shots on this PC with the next step of each, Add shots (folders or ZIPs) and Copy to USB.
- **Team now** (team leaders and admins): who works on which shot in Studio, and the figures of a day.
- **Transfers**: pause or resume task ZIPs and downloads in the panel. Settings shows the last week of transfer history for
  the signed-in account. Advanced settings controls simultaneous transfers (1–4, default 2). After a restart, standard downloads
  resume on the same site and account. Interrupted task uploads require confirmation or a fresh file selection.
- **Settings**: account, language (中文 / English), appearance, notifications, start with Windows, server address, version and
  updates with what is new in them, transfer history, sign out.
- **Tray**: closing the window keeps the app running for notifications. Unread count on the taskbar and tray.
- **Updates** from the website (no app store): checked at start, every 4 hours and from Settings → Check for updates. An
  update waits for Studio, calls, transfers and messages on their way, and the window says which. One the site marks as
  required then counts down 60 seconds. "Go back" in Settings never leads to a version the site has withdrawn.

Only the screens the account's roles allow are shown. With several roles, the menu under your initials switches between
them (Admin, Reviewer, Team leader, Tasker, Client). Each role has its own buttons (`features/shell/views.ts`), and the one
chosen stays until another is; messages, new group, meetings, projects and settings are in every one.

## How it is built

- `backend/` — the main process does all network calls (Node fetch and a WebSocket). `index.js` starts the app, shares
  what the parts use (`ctx`) and answers the window's calls; the rest is in folders by job:
  - `net/` — `api.js` (the website's API client: `X-M3D-Client: desktop/<version>`, no Origin, only the language cookie, one refresh for
    concurrent requests on a 401), response handling in `response.js`, `session-store.js` (the refresh token, encrypted with Windows safeStorage; the access token stays
    in memory) and `live.js` (the live socket `/live/ws`, reconnects by itself). `connect.js` makes the connections through the
    proxy Windows is set to and trusts the certificates Windows trusts; `why.js` says why the site cannot be reached (this PC's
    clock, a certificate, a proxy);
  - `app/` — the window (`window.js`), loading its page again after a crash (`page.js`), the tray, whether the site is reached (`connection.js`), settings, the list of window channels, the `app://` protocol, alerts and badge, the notification of a call that rings (`ring.js`), drafts and unsent messages (`drafts.js`), what an update has to wait for (`busy.js`), start at sign-in, error reports, and `selfcheck.js` (`Ybtianke.exe --self-check`);
  - `handlers/` — one file per group of window calls;
  - `transfers/` — resumable uploads (`pieces.js`, the website's own protocol), downloads (`download.js`, used through `files.js`), the transfer queue and `track.js` (a download shown as a transfer);
  - `studio/` — sets up and opens Ybtianke Studio (Blender) and reads its results; Blender gets the app's taskbar ID
    (`MODEL3D_APP_ID`) so Studio's windows group with the app on the Windows taskbar. `studio.js` sets Studio up and keeps its state, `shotlist.js` keeps the shot list, `launch.js`
    opens and closes Studio; `python.js` runs Studio's own Python, `now.js` follows what Studio writes, `addshots.js` copies shots in,
    `reviewnotes.js` puts the reviewer's notes into a returned shot. `setupwatch.js` notices a Studio that was installed, updated or
    removed while the app runs, `programcheck.js` says whether Studio's own window is open, and `siteupdate.js` opens Studio's own
    updater (Studio 0.8.5 or later) or its download page: the app never runs a Studio installer;
  - `work/` — tasks: `tostudio.js` (download into Studio) and `workflow.js` (what may be uploaded, and what is noted about it);
  - `team/` — the review lists (`reviewlist.js`), one upload and its decision (`decide.js`) and Team now;
  - `chat/` — the chats saved on this PC and Studio pictures for a chat; `updates/` — app updates and the installer of the version before;
    `shared/` — small helpers used by several folders (`fsutil.js`: is it a file, a folder, a link; a file's sha256; `hints.js`: what a person reads when something failed).
- `backend/preload.js` — the window's only way out: `window.m3d.invoke(channel, …)` for the listed channels, and events.
- `frontend/` — the window: React 19 + TypeScript, bundled by esbuild into `frontend/dist` (not in git) as an ES
  module: `app.js` starts the window and holds the screens; the heavy parts (calls, language files) load on demand from `dist/c/`. Strict
  CSP: the window loads nothing from the network; it runs sandboxed with context isolation and no Node. `frontend/src/`:
  - `app/` — start-up (`Root.tsx`), the page host and router (`router.ts` lists the pages drawn in the app), offline state;
  - `shared/lib/` — the bridge to main, API calls, stores, hooks, live events, formatting; `shared/ui/` — buttons, forms,
    dialogs, menus, the transfers dock; `shared/i18n/` — the site's texts (`locales/`) and the app's own (`words.zh.ts`, `words.en.ts`, read through `words.ts`);
  - `features/` — one folder per part of the app: `session` (sign-in), `shell` (the rail and top bar), `chat`, `calls`
    (meetings), `notices` (the announcements), `briefs` (team leaders), `guide` (a project's guide and documents), `tasks` (the tabs, and the picked task beside them or under its row in a narrow window), `studio`,
    `work` (a general project's tasks), `account` (my plan and pay), `client` (a client's projects),
    `team` (Team now), `review` (the list, the player, marked frames, the decision) and `settings`. The chat's state is split by concern (`state.ts`,
    `conversations.ts`, `drafts.ts`, `sending.ts`, …) and the screens take all of it from `chat/store.ts`. Directory lookups live in
    `chat/people.ts` and message submission in `chat/submitMessage.ts`.
    Other features can load the directory independently of the chat dialogs;
  - signed out: Sign in or Join, with offline Studio and Settings available directly; signed in: the rail with Messages, New group,
    Tasks, My projects for clients, Studio, Meetings (when the site has them), Briefs for team leaders, Review for the people who may review, Team now for leaders and
    admins, and Settings. Every other website page opens in the browser;
  - styles: the website's colours and fonts (`css/base.css` and page CSS copied from the site, with the
    rules no screen of the app uses taken out: a sheet copied again from the site brings them back) plus `css/desk.css`;
  - `shared/lib/bridge.ts` names exactly the channels and events of `backend/preload.js` (`test/bridge.test.js`).
- `backend/updates/updates.js` — electron-updater (generic feed on the website) plus `GET /api/v1/app/release`.
- `backend/app/settings.js` — the site address (entered on first start, or built in: then it cannot be changed) and the app's
  settings. The first language is the one of Windows.
- Development: `npm start`. Set `MODEL3D_USER_DATA` to another folder to run it beside the installed app (packaged builds
  ignore it).

`DESIGN.md` has the design notes and the list of website routes the app uses. `MERGE.md` describes how the app and
Ybtianke Studio work together (files only, offline and signed-in modes, live status).

Other folders:

- `scripts/`: build and release (`build.js`, `builder.js`, `release.ps1`, `candidates.js`, `sign-release.js`,
  `verify-release.js`, `verify-publisher.ps1`, `check-upgrade.js`), checks (`smoke.js`, `self-check.js`, `benchmark.js`),
  `studio-dir.js` (finds the Studio repository) and the two art generators below. `scripts/trials/` holds the website and Windows installation trials.
- `build/`: installer icons, bitmaps and `installer.nsh`.
- `test/`: desktop tests (`node --test`). `window-kit.js` loads a screen's real modules with stand-ins for the rest. `kit.js` holds what they share otherwise: a folder of their own, waiting, stand-ins for Electron.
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
Without encryption the chat cache stays in memory. The `chat_drafts` table holds drafts and messages that were
not sent, encrypted the same way. Signing out deletes both, after a question when a message was not sent. The encrypted
sign-in stays in `session.bin`. Downloaded files and Studio projects stay in their existing folders.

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

An error is said once, in one complete sentence or two: what went wrong and what to do. Its words come from the error itself
(`said()`, `StudioError`), else from the site's own reason for a refusal, else from its code or status (`backend/shared/hints.js`);
a code, a status or what a system said goes to the log only.
Keep desktop IPC names synchronized across main, preload and the renderer bridge. Use four spaces,
single quotes and explicit error paths. Keep Node services independent of Electron where practical.
Capture the session before asynchronous file or account work and check it before publishing a result.
Run `ruff format .` for Python. Commit source files and the lockfile together when changing dependencies.
The [engineering report](docs/engineering-audit.md) records an earlier audit and its validation scope.

The installer pictures are generated and committed; run the first script only after changing their drawings. The second draws the
12 original GIFs of the chat, which the website's `scripts/chat-art.py` takes into the set on the site: the app reads the set from there
(`/static/chat-art/`) and carries none of it. Both need Pillow; the installer art also needs the Windows fonts:

```powershell
python scripts/installer-art.py   # build/*.bmp
python scripts/chat-art.py <folder>/gifs.json   # the folder given to the website's scripts/chat-art.py
```

The moving icons in chat are [Noto Emoji Animation](https://googlefonts.github.io/noto-emoji-animation) by Google, under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), made smaller for the site.

## Windows release

The previous installer and feed stay in `dist`. The release script builds in `dist/candidate` and never publishes. It refuses a version that was built under `dist` before, or one older than a build there: two installers of one version cannot be told apart later. The build before this one moves to `dist/release-<version>`, or to `dist/candidate-<version>` when it was never signed. The packaged program is started once as a check (`scripts/self-check.js`), in folders of its own. CI also packages the app unsigned, starts it and runs the smoke test. Ybtianke Studio is not part of the desktop installer: build and publish its own installer from its repository.

Use a trusted Windows code-signing certificate. Set `MODEL3D_CERT_THUMBPRINT` for a certificate in the Windows store, or configure `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` for a PFX. Set `MODEL3D_PUBLISHER` to the certificate's publisher name. Keep credentials outside the repository. The separate Ed25519 update key is read from `../private/app-signing/release-key.secret.pem` or the path in `YBTIANKE_RELEASE_KEY`.

```powershell
npm.cmd run release -- -Site https://ybtianke.com -Percent 10
```

`-SkipChecks` (or `YBTIANKE_SKIP_CHECKS=1` when another script starts the release) leaves out the tests, type check, smoke test, trial start and upgrade check.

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
