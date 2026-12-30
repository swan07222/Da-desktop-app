# Model3D desktop app + Offline Studio, merged (agreed with the client 2026-12-17)

The client's idea: one desktop app that is the **fixing tool for tasks**, with **real-time chat and sign-in**.
- Easy fix logic, the client's skill checker (packer + QC), and everything a tasker needs to do a task.
- **Not signed in**: the computer works as an **offline tasker** (no network at all).
- **Signed in**: real-time chat, meetings (calls), download and upload of shots, and so on.
- **Signed in**: the company sees the tasker's **live task situation**: which shot, what step, the current check score.

## One app, two parts
- **Ybtianke (Electron, formerly Model3D)** is the home window: sign-in, chats, calls, announcements, tasks, review, transfers, settings, and
  the **Studio home** (local shots, open in Studio, check results, hand-in, upload). It looks like the website.
- **Ybtianke Studio** (formerly Model3D Studio; source in its own repository, Da-ybstudio, formerly the Offline-tasker-tool repository: Blender 5.3 + the `model3d_studio` add-on + FFmpeg + the client's skills) is
  where shots are fixed and checked. 3D editing cannot be done in Electron, so Studio stays a Blender add-on; the app
  installs it, opens shots in it and reads its results.
- They talk **through files only** (no local server, no ports):
  - app → Studio: shot folders the app puts in `jobs/`, plus `jobs/<package>/work/site.json`
    `{ taskId, org, code, downloadedAt }` for shots that came from the website; a returned shot also gets the reviewer's words and
    marked frames in `jobs/<package>/review/` (`notes.txt`, `mark-1.jpg` …), which Studio shows; Blender is started with the shot to open.
  - Studio → app: `app/settings/now.json` (see below), the existing job status files, and the finished ZIP in `finished/`.

## Folders
- Since 2026-12-23 Studio has its own installer (Da-ybstudio, `%LOCALAPPDATA%\Programs\Ybtianke Studio`) and Blender is installed
  apart. The desktop installer carries neither. Without them every button that opens Studio is switched off.
- Studio's working root is `Documents\Ybtianke Studio\` (`Documents\Model3D Studio\` up to 1.1.4, moved once when nothing in it
  is open: `backend/app/rename.js`), holding `jobs/`, `finished/`, `tmp/`, `help/`, `models/`, and `app/` copied from the installed Studio.
  On start the app (and Studio's own window) installs from the installed Studio's `resources/studio/app/` only when that Studio is newer than the installed one (its
  `tool` version or bundle revision), or when the Blender / FFmpeg pins differ (`backend/studio/install.js` installPlan):
  an update Studio installed itself is never taken back. `app/settings/` is kept and the parts replaced go to
  `app/previous` (what Studio's own "Go back" uses).
- Offline PCs that can never reach the website still update with the signed `studio-update-<v>.zip` from a USB stick
  (Studio's existing update.py: Ed25519, `signing/update-key.secret` never shipped), or with a new Studio installer.

## Modes
| | Not signed in: offline tasker | Signed in |
|---|---|---|
| Network | none (the app makes no request; only the optional update check when the person presses it) | website API only |
| Shots come from | USB stick or shared folder → "Add shots" (folders or batch ZIPs into `jobs/`) | Tasks → Take, or Fix for a returned one (the task ZIP into `jobs/`, with `site.json`), or USB as offline |
| Fix and check | Studio (Choose → Prepare → Work → Check), same packer and checker | same |
| Hand-in | "Copy to USB" (Studio's `upload.to_usb`, folder `Ybtianke-hand-in`; `Model3D-hand-in` on older sticks is still read) | "Upload" to the task (resumable pieces), the website's QC runs again; USB for shots of no website task |
| Chat, calls, announcements, briefs | hidden | yes |
| Live status | nothing is sent | sent while signed in (below) |

## Live status (signed in only)
- Studio writes `app/settings/now.json` atomically (write temp, rename):
  `{ package, step: choose|prepare|work|check, checking: bool, check: { outcome, score, parts, at } | null,
     active: bool, at }` on a step change, a check start/finish, and every 60 s while Blender has input in the last
  2 minutes (`active`). No pictures, no file contents, no keystrokes.
- The app watches it, maps `package` → `taskId` through `site.json`, and sends
  `POST /api/v1/app/now { taskId, code, step, checking, score, outcome, active, studioOpen }` on change and at most
  every 60 s; `{ studioOpen: false }` when Blender closes. Signing out stops it.
- The server keeps the latest per account (5 minutes, then "not working now"), and sends it over the live socket to the
  person's **team leader** and **admins**; the website shows it in a "Now" column (team page for leaders, people list for
  admins), and the app under **Team now**, where somebody who closed Studio is listed as "Studio closed". The tasker sees in the app exactly what is shared ("Your team leader can see: shot SH010, Fix, score 4.5").

## Meetings
The website's calls (WebRTC, `/chat/api/.../calls`) are used as they are: the app's chat screen has the same call layer.
Electron grants camera/microphone only to the app's own window (`app://m3d`).
