# Code review: desktop app and Studio — 2026-12-18

Scope: the `Da-desktop-app` folder at branch `desktop-refactor` (app 1.1.1, Studio 0.8.1).

| Area | Files | Lines |
|---|---|---|
| Main process (`backend`, preload, build scripts) | 44 | ~5,400 |
| Window (`frontend/src`, `frontend/css`) | 91 | ~16,300 |
| Studio add-on (`studio/addon/model3d_studio`) | 52 | ~16,800 |
| Studio build, shared, tests | 36 | ~7,000 |

Five reviewers read one area each. I spot-checked the most serious findings against the code. One finding turned out wrong and was dropped (the `useRows` "early return" is safe, because `refresh()` reloads the whole list). Items marked *likely* were read but not reproduced.

Each item gives the problem, then **→** the fix. Effort: **S** = under an hour, **M** = half a day to a day, **L** = several days.

---

> **Status, 2026-12-20 (app 1.1.9):** every item was checked again against the code. 197 fixed, 19 partly fixed, 4 open, 1 no longer applies. Each item starts with its status; the ones not fully fixed say what is left. Line numbers below are from 12-18 and have moved.

## P0 — fix first (crashes, lost work, security)

1. `fixed` **Studio: "Hold pose" over the whole shot crashes** — `pose_tools.py:85,199-203`. `_fence` collects no frames when the range reaches both ends of the shot, and `write()` calls `min()` on the empty table. This is the same class of error as 金博士's crash. → return early in `write()` when the table is empty; guard `_fence`. **S** *(verified)*
2. `fixed` **Studio: "Walk" to the last frame crashes** — `pose_tools.py:545,602`. `later` is empty when there are no keys after `last`, and `write(rig, later)` hits the same `min()`. → `if later:` (item 1's early return also covers it). **S** *(verified)*
3. `fixed` **Studio: moving a parented camera with the playhead outside the shot crashes after it has already removed the parent** — `scene_tools.py:317-336`. `where[here]` is a KeyError, and by then the parent, constraints and action are already gone. → clamp `here` into the range, and do the destructive steps only after all sampling succeeds. **S** *(verified)*
4. `fixed` **App puts back an older Studio over one that updated itself** — `backend/studio/studio.js:372`. It reinstalls whenever the bundled `version.json` text differs from the installed one; it never compares version numbers. Installing `studio-update-x.zip` in Studio is undone on the next app start. → install only when the bundled version is newer (or the Blender/FFmpeg pins differ); add a test. **S** *(verified)*
5. `fixed` **App's Studio swap deletes its journal even when the rollback failed** — `studio.js:447-453`. A half-swapped Studio (for example, add-on folder still under `.update-old`) is left with nothing that `recover.py` can use. → delete the journal only after every move was undone; fsync it when writing (see 41). **S** *(verified)*
6. `fixed` **Cancel, sign-out and the 60-second stall check cannot stop a download once data is arriving** — `backend/net/api.js:132` with `transfers/files.js:90-158`. `raw()` unhooks the caller's signal as soon as headers arrive. A cancelled download still finishes and is marked "done"; a stalled one holds a transfer slot forever and blocks updates. → keep the signal linked for the whole body (`AbortSignal.any`); add a test that aborts mid-body. **S** *(verified)*
7. `fixed` **Your own reusable meeting room vanishes after its first meeting ends** — `features/calls/MeetPage.tsx:43`. This is a side effect of today's "hide ended meetings" fix. → keep `closed` rooms when `r.mine`, shown as "not running". **S**
8. `fixed` **Update feed follows a site address the window can change, and installers are unsigned** — `backend/updates/updates.js:120`, `handlers/settings.js:41-57`. Any script running in the window could point the app at another server and have its installer run on the next quit. → take the update feed from the built-in `build/site.json`, require https, sign the app and set `publisherName` (see 9 and 109). **M**
9. `fixed` **Electron fuses not set** — `package.json` build section. The installed exe still honours `ELECTRON_RUN_AS_NODE`, `--inspect`, `NODE_OPTIONS`, and loading code from outside the asar. → add `electronFuses` with runAsNode, NODE_OPTIONS and inspect off, onlyLoadAppFromAsar on, and asar integrity on. **S** *(verified: none set)*
10. `fixed` **Studio starts blank if the start-up timer fails** — `studio/addon/model3d_studio/__init__.py:22`. `_start` has no try, and `temp.mkdir` lacks `parents=True`. → wrap it, show an error panel with a "Make help file" button, and use `mkdir(parents=True)`. **S** *(verified)*
11. `fixed` **Studio's window build can stop half-way forever** — `look.py:327`. An error in the `_build` generator drops the timer and leaves `building()` true, so overlays and the watch timer stop for the session. → try/finally that clears `_job` and reports the error; fall back to a plain layout. **S**
12. `fixed` **Peek and "view original" open a file from a folder that has just been deleted** — `desk.py:169-182, 644-656`. Textures and video go missing, Ctrl+S fails, and the old shot's cards stay on screen. → keep a fixed peek folder until the next load, and reset the model on peek. **M**
13. `fixed` **Fix mode deletes the local shot before the new copy has downloaded** — `backend/studio/review.js:195`. On a slow or failed download the shot is gone. → download and import into a temp folder, then swap. **S**
14. `fixed` **Help file picks the wrong "latest" checks from 1 January** — `helpfile.py:93`, `shared/packcheck.py:310-318`. Check folders are named month-day-time with no year, so December sorts after January. Due in two weeks. → sort by the result's start time or mtime, or add the year. **S**
15. `fixed` **App and Studio unpack the same ZIPs at once** — `studio.js:591` (`add`), `work/workflow.js:157` (`toStudio`). Only `listFresh` checks `running()`. Downloading to Studio or adding from USB while Studio is open gives half-made shot folders. → check `running()` in `unpack`/`unpackNow` and leave the ZIP for Studio; or add one cross-process unpack lock. **S** *(two reviewers found it)*
16. `fixed` **Revoked sign-in during a live-socket refresh is never shown** — `backend/net/live.js:40,104`. The refresh is refused and the token forgotten, but `onSignedOut` never fires, so the window stays "signed in" while every action fails. → have `api.refresh()` call `onSignedOut` when refused. **S**
17. `fixed` **Studio rebuilds skinned people with the whole body on the torso when the mesh has Subdivision or Mirror** — `people.py:218-259`. Points come from the evaluated mesh and weights from the original, the counts differ, and it silently falls back to TORSO. → read weights from the evaluated mesh (or evaluate with only the Armature modifier); log the fallback. **M**
18. `partly fixed` **Studio panels go blank on a stale card index or a missing report** — `ui.py:298, 560, 818, 1248, 1440`; `work.py:689-707`; `ui_work.py:140`; `picture.py:149`; `desk.py:768-789`. `m.cards[m.card]` is used without a bounds check, and `m.report.get` is called while `report` can be None. → one `Model.open_card` property that returns None when out of range; `(m.report or {})`. **S** *Status 2026-12-20: Model.open_card added; editing.py and editing_ui.py still index m.cards[m.card].*
19. `fixed` **Duplicate text keys: the useful message loses** — `texts_work.py:39` vs `:96-97`, plus about 20 keys repeated between `texts.py` and `texts_more.py`. "Add a floor or seat under Room first" is replaced by "There is no surface under it". → pick one wording per key; raise on duplicate keys when merging, with a test. **S** *(verified)*
20. `fixed` **Update that leaves out a folder deletes that folder** — `update.py:82,150-153`. An "add-on only" signed update removes skills/, scripts/ and sample/. → in `read()`, require every FOLDERS/FILES name to be present. **S**

## P1 — next (wrong results, freezes, robustness)

### Main process
21. `fixed` **Request timeout stops at headers; reading the body can hang forever** — `api.js:120,133`. → keep the deadline running until the body is read. **S**
22. `fixed` **settings.json write throws when Windows briefly locks it; start-up can exit** — `app/settings.js:26`, `index.js:260`. → retry the rename with back-off, and never throw to callers. **S**
23. `no longer applies` **A damaged settings.json silently resets everything; non-object JSON throws at load** — `settings.js:25`. → accept only a plain object, and rename the bad file to `.bad`. **S** *Status 2026-12-20: settings.json replaced by the SQLite settings table.*
24. `fixed` **Studio "running?" check runs `tasklist` synchronously every few seconds after a restart** — `index.js:94`. → async `execFile` with a background-refreshed answer, or a process creation-time check. **S**
25. `fixed` **Multi-GB ZIPs hashed synchronously on the main thread** — `studio.js:234, 263-274, 583`. The window, tray and call audio freeze. → hash with a stream or worker and show "verifying" meanwhile; use an LRU cache instead of `clear()` at 500 entries. **M** *(two reviewers)*
26. `fixed` **"Send Studio screenshot" matches any window whose title contains "blender"** — `handlers/chat.js:65`. A browser tab on Blender docs gets posted to chat. → match the Studio process id or its exact title, and preview the picture before sending. **S**
27. `fixed` **Review downloads bypass the transfer system** — `review.js:112`. They have no progress or cancel, and auto-install can quit the app mid-download. → run them through `transferStart` with a signal. **M**
28. `fixed` **Review/fix import writes into jobs/ outside the exclusive queue** — `review.js:138`. → wrap it in `studio.exclusive()`. **S**
29. `fixed` **"In a call" flag can stay on forever and block updates** — `handlers/app.js:46`. → reset it on `render-process-gone` and on window reload. **S**
30. `fixed` **Upload `finish` request has no retry** — `transfers/files.js:274`. → retry it on 0/408/429/5xx with the piece back-off. **S**
31. `fixed` **Failing "after upload" step becomes an unhandled rejection** — `transferflow.js:154`. → add a final `.catch` that records the error on the transfer. **S**
32. `fixed` **Test-only overrides `MODEL3D_DOCUMENTS` and `MODEL3D_STUDIO_APP` work in the installed app** — `index.js:74`. → gate them on `!app.isPackaged`. **S**
33. `fixed` **Plain `http:` site accepted; passwords and tokens would travel unencrypted** — `settings.js:14`. → refuse http outside localhost in packaged builds. **S** *(verified)*
34. `fixed` **Shot list rebuilt about 7 times for one upload click** — `work/workflow.js:65`. → build it once per action, or cache it and invalidate from the watchers. **M**

### Window
35. `fixed` **Tasks opens on the wrong tab: the "fix first" view is overwritten on mount** — `TasksPage.tsx:65-66`. → skip the effect on the first render. **S** *(verified)*
36. `fixed` **Picked task highlight set with `classList` is wiped by React re-renders** — `TasksPage.tsx:96`. → pass a `picked` prop to Row. **S** *(verified)*
37. `fixed` **Router hands `undefined` to the page host when the reply has no page** — `router.ts:133`. → show the error page instead. **S** *(verified)*
38. `fixed` **"Fetch all" toast says N tasks but only 50 were fetched** — `TasksPage.tsx:143`. → say "50 of N". **S** *(verified)*
39. `fixed` **Four Task sections each poll the same live endpoint** — `useRows.ts:227`. → one shared, ref-counted poller. **M**
40. `partly fixed` **Tasks page fetches the 3 other tabs as full pages on every rows change** — `TasksPage.tsx:71`. → use a counts endpoint and depend on tab/org only. **M** *Status 2026-12-20: reload throttled (OTHERS_AGAIN); still full pages, no counts endpoint.*
41. `fixed` **Stale room reply can hang up a call that just connected** — `callStore.ts:217`. → number the requests and ignore older answers. **S**
42. `fixed` **Chat store `start()` runs during render** — `ChatPage.tsx:86`. → move it into `useEffect`. **S**
43. `fixed` **Whole file (up to 50 MB) read into the window for each chat upload, then copied over IPC** — `chat/store.ts:487`, `app/net.ts:26`. → pass the file path to main and stream it from disk. **M**
44. `partly fixed` **Ids interpolated into URL paths without encoding** — `chat/store.ts:301` and about 15 other places. → a small `path` tagged template that encodes each value. **M** *Status 2026-12-20: path`` used widely; NoticeGate.tsx still builds `${item.id}` raw.*
45. `fixed` **Shell (the left rail) remounts on every navigation** — `PageHost.tsx:178`. Each click re-runs the rail's hooks and IPC calls; this is a likely cause of the remaining rail flicker. → render Shell once above the keyed page. **M**
46. `fixed` **Remove member and leave group happen on one click** — `chat/dialogs.tsx:286,292`. → confirm first. **S**
47. `fixed` **Auto-translate fires on most messages for Chinese readers** — `Translate.tsx:107`. Any 3 Latin letters (URLs, shot codes) count as foreign, and the cache is unbounded. → strip URLs and codes, require a Latin share above about 50%, and cap the cache (LRU). **S**

### Studio — files, update, build
48. `fixed` **Committed update reported as "failed" when the cleanup of `.update-spare` fails** — `update.py:165`, `recovery.py:40-42`. → after commit, clean up best effort and still report success. **S**
49. `fixed` **"Go back" is undone at once because the same update is offered again** — `update.py:213-221`, `flow.py:248-284`. → remember the declined version. **S**
50. `fixed` **Update installed while Studio runs mixes old in-memory code with new files** — `flow.py:292`. → after installing, block work behind "Restart Studio now". **M**
51. `fixed` **App's swap journal is not fsynced** — `studio.js:427-430`. → fsync before the rename. **S**
52. `fixed` **state.json corruption treated as empty, then overwritten** — `jobs.py:69-74, 209-214, 280-286`. → keep a `.bak`, rename the bad file aside, and stop with a message. **M**
53. `fixed` **`os.replace` fails on Windows while another Python process reads the file** — `jobs.py:54-66`, `nowfile.py:49-64`, `recovery.py:31`. → one atomic-write helper with retries (see 196). **S**
54. `fixed` **Helper "mark" writes state.json without the shot lock** — `backend/studio/studio-helper.py:65-73`. → leave a request file for Studio, or use a cross-process lock. **M**
55. `fixed` **Batch ZIP hashed in full for each conflicting shot, on every list** — `jobs.py:432, 492-505`. A 20 GB batch with 10 conflicts means about 200 GB read per refresh. → hash once before the loop, and remember conflicts by name, size and mtime. **S**
56. `fixed` **Shot ZIPs inside a compressed batch are decompressed many times** — `jobs.py:402-413`. → extract each inner ZIP to a temp file first. **S**
57. `fixed` **Full video hashed again on every check, ignoring the cache** — `jobs.py:246-254`, `coordinator.py:21`. → use `video_digest()` when size and mtime match. **S**
58. `partly fixed` **Hand-in reads each ZIP 4-5 times, and the read-back comes from the file cache** — `upload.py:134-224`. → hash while copying; do a real uncached read-back. **M** *Status 2026-12-20: hashed while copying, but _whole re-reads the target again after.*
59. `fixed` **FAT32 sticks: ZIPs of 4 GB or more fail with "try again"** — `upload.py:161-214`. → detect FAT32 and say "format the stick as exFAT"; map winerror 223. **S**
60. `fixed` **ffprobe JSON is parsed together with stderr** — `setup_scene.py:26-31`. One decoder warning makes a playable video "cannot be opened". → read stdout separately; replace `assert`. **S**
61. `fixed` **No timeout on the packer and checker subprocesses** — `shared/packcheck.py:119-147`. → a watchdog on log and output growth, and a ceiling scaled to the frame count. **S**
62. `fixed` **`rebuild_hash` raises StopIteration, not Stop** — `packcheck.py:211-216`. The check thread dies with no result. → `next(..., None)` and a clear Stop. **S**
63. `fixed` **Help file leaks the computer name and short (8.3) paths** — `helpfile.py:24-47`, `flow.py:334`. → scrub COMPUTERNAME, short and URL-encoded paths, and use a CJK-aware word boundary. **S**
64. `fixed` **Help file README promises names were replaced, but the attached .blend still holds full paths** — `helpfile.py:134-140`. → correct the README text, or make the paths relative first. **S**
65. `fixed` **`is_link` treats OneDrive placeholder files as links** — `jobs.py:77-83, 178-182`. On redirected Documents folders, shots show "video missing". → check the reparse tag, and warn about or avoid OneDrive folders. **M**
66. `fixed` **Archived ZIPs grow without limit** — `storage.py:101-187`. → keep the newest 2 per shot plus the one in use. **S**
67. `fixed` **Self-test hashes every bundled file on every start** — `selftest.py:27-33`. → cache by size and mtime, check sizes first, and keep a full rehash for "Repair". **S**
68. `fixed` **Start bat exits without a word when recovery fails** — `build.py:72-100`. → print a bilingual message, pause, and write `recover.log`. **S**
69. `fixed` **Build signs whatever is in the working tree** — `build.py:193-256`. → refuse a dirty tree for `--update`, record the commit, and run `update.read()` on the result. **S**
70. `fixed` **Skills `RELEASE.json` (the QC version) is not pinned** — `build.py:176-179`. → add its hash to `pins.json`. **S**

### Studio — steps, panels, drawing
71. `fixed` **Gap measurement runs twice on every redraw** — `picture.py:633, 511, 1396`. Heavy scenes drop to a few frames per second. → cache it by frame and depsgraph update. **M**
72. `fixed` **Draw callbacks have no try and can leave the GPU blend state set** — `picture.py:1392-1436`. → try/finally, logging each error once. **S**
73. `fixed` **The `_watch` timer dies silently on one error** — `picture.py:1230`. → catch, log once, keep the timer running. **S**
74. `fixed` **One-shot timers (`_land`, `_look_through`, `_first_practice`) have no try and leave flags stuck** — `flow.py:1239, 1140, 521`. → try/finally that clears `_landing`. **S**
75. `fixed` **Opening another .blend mid-check leaves the shot locked and the old cards showing** — `flow.py:1028`. → cancel the task, release the lease, reset the model. **M**
76. `fixed` **`save()` catches only RuntimeError; an OSError in the bookkeeping looks like a successful save** — `flow.py:886`. → catch OSError around the post-save steps. **S**
77. `fixed` **`before-preparation.blend` copy is not atomic and runs on the main thread** — `flow.py:669`. → copy to `.part`, check the size, then replace. **S**
78. `fixed` **`preview_keep` saves "before fix" from the last save, not the current state** — `work.py:641`. "Undo fix" loses recent edits. → save a copy of the current state first. **M**
79. `fixed` ***Likely:* `preview.saved` can never be set** — `flow.py:982-988`. The early return runs whenever a preview is open, so `preview_drop` may take the wrong branch. → set it before returning. **S** *(read, not reproduced)*
80. `fixed` **`reopen()` does not handle Stop** — `flow.py:1119`. Going back to a missing version shows a traceback. → catch it and show a message. **S**
81. `fixed` **Error text lost when the fail handler itself raises** — `flow.py:185`. → wrap the handler and keep the original error. **S**
82. `fixed` **A new task is dropped without notice while one runs** — `flow.py:98`. → show "busy", or grey out the buttons. **S**
83. `fixed` **Progress updates race between the worker and `_tick`** — `flow.py:68,170`. → only `_tick` writes progress, via a lock or queue. **S**
84. `fixed` **`add_person`/`remove_person` skip the can-change guard** — `work.py:279-321`. → one guard for every changing action. **S**
85. `fixed` **`_camera` global survives between shots** — `work.py:457`. → reset it on open. **S**
86. `fixed` **"Go back" restores by list index, which can shift before the click** — `work.py:1153`. → pass the version name instead. **S**
87. `fixed` **The pick operator swallows left clicks even when nothing is being placed** — `work_buttons.py:216`. → return PASS_THROUGH. **S**
88. `fixed` **`resume()` raises StopIteration when the remembered shot is gone** — `desk.py:482`. **S**
89. `fixed` **`compare()` evaluates every key frame synchronously with no progress or cancel** — `work.py:1029`. → run it as a flow task. **M**
90. `fixed` **`video_identity` joins a hashing thread on the main thread** — `work.py:1008`. **S**
91. `fixed` **`seen_best` runs 12 frame changes per person on open** — `flow.py:815`. → cache per shot. **M**
92. `fixed` **`_before_save` waits for versions and reloads the video on every autosave** — `flow.py:964`. → save the version in the background, and keep the video instead of removing it. **M**
93. `fixed` **Practice copies are never cleaned up** — `flow.py:505`. Gigabytes build up over weeks. → delete folders of dead processes on start. **S**
94. `fixed` **About 30 model fields are added on the fly with `getattr`** — `model.py:27`. They are never reset between shots. → declare them all, and add `Model.reset_shot()`. **M**

### Studio — people and fixes
95. `fixed` **Mirrored (negative-scale) parts come out inside-out after a rebuild** — `people.py:219,233,404`. → reverse the face order when the determinant is negative. **S**
96. `fixed` **Degenerate frames give NaN or zero rotations** — `people.py:125-130,189-200`. → check lengths and fall back, or keep the person as is. **S**
97. `fixed` **Failed or cancelled people preparation leaves renamed originals and half-built copies** — `people.py:638-676`. → try/finally that undoes the renames and removes the new objects. **M**
98. `fixed` **People duplicated in Blender (`.001` names) are not recognised** — `bodies.py:101-106`, `people.py:72-83`. → strip `.NNN` before matching. **S**
99. `fixed` **Clipping depth and tolerance measured in the object's own units, not metres** — `contact_fixes.py:143-150, 348-372`. Wrong on scaled props. → work in world space. **M**
100. `fixed` **Clipping fixes run millions of Python ray casts** — `contact_fixes.py:118-200, 367-439`. Studio can freeze for minutes. → one inside test per point, solve directions analytically, and subsample. **L**
101. `fixed` **`people.remove` deletes every unused mesh, armature and action in the file** — `people.py:570-576`. This can delete preview copies. → remove only the removed objects' own data. **S**
102. `partly fixed` **Matrices inverted with no zero-scale fallback** — `fixes.py:243`, `contact_fixes.py:275,348,482`, `pose_tools.py:481-534`, `editing.py:46,286,295`. → `inverted_safe()`, or turn the error into a Stuck message. **S** *Status 2026-12-20: geometry.inverse uses inverted_safe; pose_tools.py still calls rig.matrix_world.inverted().*
103. `fixed` **Raising a support moves people by the full amount in one frame** — `editing.py:323-341`. The checker flags it as a jump. → ease it in and out. **S**
104. `fixed` **Floor lookups ray-cast every mesh in the scene, every frame** — `pose_tools.py:437-457`. → check bounding boxes first, or use one `scene.ray_cast`. **M**
105. `fixed` **Fix previews evaluate every curve on every frame up to 7 times** — `fixes.py:123-161`. → sample only near the edited range. **M**
106. `fixed` **Rebuild sweeps the whole shot up to 4 times, with `to_mesh` per mesh per frame** — `people.py:271-277, 618-670`. → refine only near the worst frames, and pre-filter by bounding box. **M**
107. `fixed` **`guard.run` keeps every bone matrix of every frame in memory (about 300 MB on long shots)** — `guard.py:162-208`. → float32, or a hash per frame. **M**
108. `fixed` **Moving collider pieces rebuilt with per-vertex Python loops on every frame** — `contact_fixes.py:74-115, 215-222`. → `foreach_get`, and cache the island topology. **M**

## P2 — security hardening, release and process

109. `partly fixed` **Sign the installer** (and Studio's exe); without it Windows SmartScreen warns and electron-updater cannot verify the publisher. — `scripts/build.js:70`. **M** *Status 2026-12-20: scripts/builder.js:20-30 signs when CSC_LINK/thumbprint given; unsigned build still allowed.*
110. `fixed` **Screen share picks the first screen with no picker** — `index.js:363`. → let the person choose. **M**
111. `fixed` **Crash log writes unscrubbed stacks** — `index.js:122`. → pass them through `scrub()`. **S**
112. `fixed` **Update errors are not logged anywhere** — `updates.js:40`. → a small scrubbed logger into `main.log`. **S**
113. `partly fixed` **Synchronous `safeStorage` calls are deprecated in Electron 45** — `session-store.js:20`, `chatcache.js:19-39`. → move to the async API and honour `shouldReEncrypt`. **M** *Status 2026-12-20: backend/net/sealed.js async + shouldReEncrypt; session-store.js:58 load() still sync decryptString.*
114. `fixed` **`uncaughtException` is logged and the app keeps running in an unknown state** — `index.js:130`. → offer a restart when idle. **S**
115. `fixed` **Notifications can be garbage-collected before they are clicked** — `alerts.js:97,107`. → keep them in a Set. **S**
116. `fixed` **Ignored results of `shell.openExternal`/`openPath`** — `handlers/app.js:50`, `handlers/studio.js:58,64`. **S**
117. `fixed` **Unread baseline not reset on sign-out** — `alerts.js:51`. **S**
118. `fixed` **Build runs electron-builder through a shell (DEP0190; breaks on paths with spaces)** — `scripts/build.js:76`. **S**
119. `partly fixed` **Studio update key is plain hex on disk, with no rotation plan** — `build.py:241-246`, `update.py:24`. → encrypt it at rest, add a key id and allow a key list. **M** *Status 2026-12-20: update.py:32 TRUSTED key list with ids; key still plain hex (build.py:409).*
120. `fixed` **Hand-written Ed25519 has no RFC 8032 test vectors** — `signature.py:104-113`. **S**
121. `open` **Blender input pinned to a Program Files install** — `pins.json`. → pin the official zip. **S** *Status 2026-12-20: studio/pins.json blender path still C:/Program Files/Blender Foundation/Blender 5.3.*
122. `fixed` **Release ZIPs are not reproducible (timestamps)** — `build.py:224-255`, `packcheck.py:197`. **S**
123. `fixed` **`update.json` version not checked against the shipped `version.json`** — `update.py:82-101`. **S**
124. `fixed` **Malformed signed `update.json` crashes `read()`** — `update.py:76-77`. **S**
125. `fixed` **Duplicate check in `update.read` is quadratic** — `update.py:96`. **S**
126. `fixed` **Coordinator queue holds the update lock for hours** — `coordinator.py:36`. → a separate queue lock. **S**
127. `fixed` **Review still: `TimeoutExpired` not handled, and `#` in a folder path breaks the render** — `coordinator.py:69-87`, `in_blender/review_frame.py:12`. **S**
128. `fixed` **`open.json` request can be lost between read and unlink** — `nowfile.py:66-77`. → claim it by renaming first. **S**
129. `fixed` **now.json timing uses the wall clock** — `nowfile.py:35-146`. → use monotonic time for intervals. **S**
130. `fixed` **App helper's 30-minute timeout can kill a long USB hand-in** — `studio.js:603`. **S**
131. `fixed` **`hand-in.csv` locked by Excel makes a good copy look failed** — `upload.py:228-248`. **S**
132. `fixed` **App install step deletes Blender/FFmpeg before copying the new ones** — `studio.js:388-397`. → copy to `.new`, then swap. **S**
133. `fixed` **`Bundle.version` reads `version.json` on every access with no error handling** — `bundle.py:24-25`. **S**
134. `fixed` **Video frame cache (`ref-*.jpg`) is never pruned** — `desk.py:416-436`. **S**
135. `fixed` **Help file collection fails if a file vanishes during a check** — `helpfile.py:97`. **S**
136. `fixed` **Chat cache re-encrypted and written synchronously on every chat event** — `chatcache.js:34`. → longer debounce, async write. **S**
137. `fixed` **Each live chat event fans out into 3-4 requests** — `alerts.js:29`. → debounce per conversation. **M**
138. `fixed` **Large synchronous file copies after an update download** — `updates/installers.js:25`, `handlers/studio.js:49`. **S**
139. `fixed` **Review probing downloads the start of each candidate file** — `review.js:78`. → use HEAD. **S**
140. `fixed` **Studio and the Blender theme**: the "lines" view (`editing.py:463`) and `_bright_lines` (`work.py:1119`) change the user's theme wire colour and never restore it; `set_look`/`lock_keys` (`look.py:27,364-383`) change preferences and disable keymap items. → store the originals and restore them on exit. **M**

## P3 — window quality, accessibility, CSS

141. `fixed` **Notice check compares against translated text** — `chat/store.ts:452`. Breaks after a language switch. **S**
142. `fixed` **Upload progress is fake (0% then 100%)** — `app/net.ts:192`. → progress events from main. **M**
143. `fixed` **Aborting a fetch does not cancel the request in main** — `app/net.ts:247`. → `site.cancel(id)`. **M**
144. `fixed` **Message list rebuilds Dates every render, so `memo(Bubble)` never helps; `hidden.includes` is O(n·m)** — `Messages.tsx:237-238`. **M**
145. `fixed` **Pending-message dedupe by text hides a second identical message** — `Messages.tsx:240`. → a client nonce. **S**
146. `fixed` **Long-press timer not cleared on unmount** — `Messages.tsx:87`. **S**
147. `fixed` **Composer: dead hidden file input; timers without cleanup** — `Composer.tsx:42,145,164`. **S**
148. `fixed` **setState after unmount in several async handlers** — `Translate.tsx:133`, `ChatList.tsx:147`, `dialogs.tsx`, `Root.tsx`, `TasksPage` sendAll. → one `useMounted` helper. **S**
149. `fixed` **`sendAll` is sequential, with no progress or cancel** — `TasksPage.tsx:175`. **S**
150. `fixed` **"Load more" on Tasks leaves the app for the website** — `TasksPage.tsx:310`. **M**
151. `fixed` **Server photo URL put straight into CSS `url()`** — `chat/parts.tsx:14`, `shared/ui/bits.tsx:81`. **S**
152. `fixed` **Chat Back/Forward id regex differs from the router's** — `ChatPage.tsx:130`. **S**
153. `fixed` **ChatList recomputes people lookups per row on every keystroke** — `ChatList.tsx`. **S**
154. `fixed` **Captions and the mic test re-render every call-store watcher** — `callStore.ts`, `MeetPage.tsx:498-505`. **S**
155. `fixed` **Ended-meeting history and notes download are dead code (`SHOW_ENDED=false`)** — `MeetPage.tsx:148`. → a "Past meetings" link for own rooms, or delete. **S**
156. `fixed` **Website-iframe leftovers in calls and chat** — `callStore.ts:519-538`, `Shots.tsx:6`, `chat.css body.ch-embed`, `overlay.tsx` `.sb`. → delete. **S**
157. `fixed` **Duplicate and dead live start/stop calls** — `PageHost.tsx:218`, `Shell.tsx:412`, `live.ts:116`. **S**
158. `fixed` **Forced re-render via `session.set({...now})`** — `Root.tsx:258`. **S**
159. `fixed` **Formatter always uses zh-CN; orphan doc comments** — `format.ts:366,375`, `i18n.ts:64`. **S**
160. `open` **Two translation systems (`t()` JSON and `w()` in words.ts)** — `words.ts`. → migrate gradually to one. **L** *Status 2026-12-20: words.ts w() still imported by 22 files alongside t().*
161. `fixed` **Untyped bridge events and `as unknown as` casts** — `bridge.ts:27,35`, `Shell.tsx:410`, `hooks.ts:6`. → an EventMap type. **M**
162. `partly fixed` **IPC channel list kept by hand in three files** — `bridge.ts`, `preload.js`, `app/channels.js`. → generate from one list. **M** *Status 2026-12-20: still hand-kept in three files; test/bridge.test.js checks they match.*
163. `fixed` **Modal ids from `Math.random`** — `overlay.tsx`. → `useId()`. **S**
164. `fixed` **Menu items keyed by label** — `Menu.tsx:22`. **S**
165. `fixed` **Accessibility: picking tasks is mouse-only** — `TasksPage.tsx:100,238`. → a checkbox per row. **S**
166. `fixed` **Accessibility: Tasks tabs have no arrow-key support** — `TasksPage.tsx:225`. **S**
167. `fixed` **Accessibility: the message action menu has no keyboard support** — `Messages.tsx:141`. → reuse `useMenuKeys`. **S**
168. `fixed` **Accessibility: @-mention and Search lack combobox ARIA** — `Composer.tsx:135`, `Search.tsx:58`. **S**
169. `fixed` **Accessibility: incoming call dialog does not take focus; the call timer re-renders the whole dock every second** — `CallLayer.tsx:143`. **S**
170. `fixed` **Accessibility: rail label hard-coded "Ybtianke"; English fallbacks in `DESK_PAGES`** — `Shell.tsx:419`, `router.ts:74`. **S**
171. `fixed` **CSS: photo bubble image defined in four places** — `desk.css:302-356`, `chat.css:93,268`. → keep one rule (today's fix is one of them). **S**
172. `fixed` **CSS: message action menu defined three times; the `:first-of-type` rule almost never matches** — `desk.css:313,365,368`, `chat.css:261`. **S**
173. `fixed` **CSS: dead and duplicate rules** — `.dk-rail-me` twice, `.dk-app .dk-app .ch-bubble`, the reused `.dk-top` — `desk.css:110-322`. **S**
174. `fixed` **CSS: two danger-button styles; hard-coded status colours that break dark mode** — `desk.css:78-80,364`. **S**
175. `partly fixed` **CSS: 29 `!important` rules** — `base`, `org`, `account`, `chat`, `desk`. → CSS `@layer` for base, site and desk. **M** *Status 2026-12-20: 19 !important left (base 10, account 4, chat 4, desk 1); @layer only for reset.*
176. `open` **About 10 window files over 400 lines** — `words.ts`, `callStore.ts`, `MeetPage.tsx`, `chat/store.ts`, `Row.tsx`, `TasksPage.tsx`, `MeetingScreen.tsx`, `CallLayer.tsx`; `base.css` has 1,431 lines. → split along the existing seams. **L** *Status 2026-12-20: 8 files still over 400 lines; base.css 1,416 lines.*
177. `fixed` **useRows header says "every 3 s", but the code polls every 30/60 s; one Chinese-only comment** — `useRows.ts:3,200`. **S**

## P4 — Studio code quality and smaller issues

178. `fixed` **`_tick` prints the same traceback twice a second for ever** — `flow.py:134`. → print once, then count repeats. **S**
179. `fixed` **Code assumes `windows[0]` exists and is the Studio window** — `flow.py:200`, `work.py:27`, `ui.py:504,602`, `look.py:96`. → one `main_window()` helper. **S**
180. `fixed` **`os.startfile` errors become raw Python popups** — `flow.py:494`. **S**
181. `fixed` **`fit()` gives end < start for a 0-frame video** — `flow.py:630`. **S**
182. `partly fixed` **Default people names are English only** — `flow.py:726`. **S** *Status 2026-12-20: numbered names are bilingual (texts_desk.py:62); colour names "red person" still English-only (colours.py:22-47).*
183. `fixed` **Stale-state polling reads JSON twice a second** — `flow.py:1103`. → cache by mtime. **S**
184. `fixed` **`unregister` leaves timers and trackers registered** — `flow.py:1314`, `__init__.py`. **S**
185. `fixed` **Closing can freeze for 20 s, and a preview error skips the save** — `flow.py:1326`. **S**
186. `fixed` **`_after_undo` drops the preview without finishing it** — `flow.py:1016`. **S**
187. `fixed` **Text measured with blf on every draw, sometimes twice** — `ui.py:25,783`. **S**
188. `fixed` **Each "Show me" press registers another flashing timer** — `ui.py:287`. **S**
189. `fixed` **Settings file read on every redraw while practising** — `ui.py:801,887`. **S**
190. `fixed` **Error details and card details share one toggle** — `ui.py:857`. **S**
191. `fixed` **Shot list does file I/O for every shot in every redraw** — `ui.py:959-1023`, `upload.py:114-130`. *(two reviewers)* **S**
192. `open` **Inline bilingual strings bypass the text tables** — `ui.py:1570`, `ui_work.py:126,462`, `desk.py:165,803`. **S** *Status 2026-12-20: inline zh/en strings still in desk.py:121-144, editing.py:67-418, work.py:761.*
193. `fixed` **Registering twice makes the top-bar draw call itself** — `ui.py:1716`. **S**
194. `fixed` **Models page, earlier versions and look frames recomputed every draw** — `ui_work.py:451-599`. **S**
195. `fixed` **`PoseDrag.done`, `AxisDrag` (sets the frame on every mouse move), ghosts rebuilt every draw** — `picture.py:254,414,697`. **S**
196. `partly fixed` **About eight hand-written "write .part then replace" helpers, some with fsync and some without; three version-compare helpers** — `jobs.py`, `nowfile.py`, `versions.py`, `recovery.py`, `coordinator.py`, `storage.py`, `build.py`, `studio.js`. → one `atomic_write` and one version compare. **S** *Status 2026-12-20: fsutil.atomic_write/version_key exist; studio.js:370-385 still writes .part by hand.*
197. `partly fixed` **Update swap written twice (Python and JS), with the name list in three places** — `update.py:29`, `recovery.py:9`, `studio.js:29,418`. → have the app call a helper `swap` command. **M** *Status 2026-12-20: helper swap used, but JS swapParts fallback stays (install.js:56); names listed 3 times.*
198. `fixed` **Shot status logic duplicated in Python and JS** — `studio.js:186-259`, `jobs.py:126-244`. → helper answers `list` as JSON, or a shared golden test. **M**
199. `partly fixed` **`packcheck.py` only exists after a build, so tests need the full dist** — `build.py:201`, `tests/run.py`. → put `shared/` on the path for unit tests. **S** *Status 2026-12-20: packcheck shim loads shared/ (addon packcheck.py); tests/run.py:18 still needs built Python.*
200. `fixed` **Same "move person by per-frame deltas" written twice** — `fixes.py:224-268`, `contact_fixes.py:257-299`. **S**
201. `fixed` **Lowest point and bounds helpers written 4-5 times, and they disagree** — `people.py`, `pose_tools.py`, `scene_tools.py`, `contact_fixes.py`, `models.py`. Props settle by the box corner, so rotated props float. → one `geometry.py`. **M**
202. `fixed` **Two-bone limb solve written three times** — `pose_tools.py:260,340,714`. **S**
203. `fixed` **`rig_of` written twice; editing.py imports it from the UI module** — `contact_fixes.py:40`, `picture.py:142`. **S**
204. `fixed` **Import cycles hidden by imports inside functions, including inside hot loops** — `pose_tools.py:155`, `editing.py`. → a small `frames.py`. **S**
205. `partly fixed` **`editing.py` mixes drawing, a 40-way dispatcher and geometry** — `editing.py:389-767`. → split into ops and UI. **M** *Status 2026-12-20: drawing moved to editing_ui.py; dispatcher (editing.py:469) and geometry still together.*
206. `fixed` **Long dense lines and inline Chinese-keyed tables** — `people.py:19-25,167,371`, `pose_tools.py:300`. → named PARENT and SIDE tables. **M**
207. `fixed` **Two different constants named `NEAR`** — `people_limits.py:4`, `fixes.py:18`. **S**
208. `fixed` **Unnamed thresholds across the fixes (.06, .3, 15 m, 2.5 m, 400 edges, …)** — five files. → named constants with units. **S**
209. `fixed` **Preview restore saves only location and quaternion** — `fixes.py:34,48`. Euler rotations and scale are lost. **S**
210. `fixed` **Model names cut by characters, not bytes (Blender's limit is 63 bytes)** — `models.py:96-100,260`. **S**
211. `fixed` **Bounds in model import use per-vertex Python loops** — `models.py:236-290`. **S**
212. `fixed` **Quaternion interpolation check can give NaN and skip a key** — `people.py:531-537`. **S**
213. `fixed` **`curves()` assumes every strip has channelbags** — `people.py:543-547`. **S**
214. `partly fixed` **Props ending in 头/Head/Body are classified as body parts** — `bodies.py:14-16`. **S** *Status 2026-12-20: bodies.py:200-209 needs a separator for 头/Head/Body; "Statue_Head" still matches.*
215. `fixed` **`people_names()` rebuilt for every object test, including in draw** — `scene_tools.py:178-194`, `editing.py:762`. **S**
216. `fixed` **Empty `make_library.py` ships in the add-on** — delete it. **S**
217. `partly fixed` **Main process: `ctx` is an order-dependent service locator; `index.js` does too many jobs** — `index.js:141`. → explicit factory arguments; move the window, tray and online state out. **M** *Status 2026-12-20: alerts and protocol moved out, but ctx is still order-dependent (index.js:229).*
218. `partly fixed` **Main process: `studio.js` is 789 lines with many jobs** — split it into jobs, install, python and launch modules. **M** *Status 2026-12-20: install/shots/files/repairs split out; studio.js still 631 lines, createStudio is lines 80-617.*
219. `fixed` **Main process: duplicated constants (shot name regex, active states, percentage formula, ZIP stem)** — `review.js:23` and others. **S**
220. `fixed` **Quick check reads the last saved file** — `quick.py:43`. → confirm it saves first, and show "checked as of". **S**
221. `partly fixed` Small cleanups: `upload_action` shadows `job` (`flow.py:467`), redundant `not j.problem` (`flow.py:586`), button-name check order (`work_buttons.py:58`), cancel leaves `placing_on` (`work_buttons.py:201`), compare buttons have no None guard (`work.py:1052`), `show_all_frames` with no `next` default (`look.py:271`), preview images never freed (`desk.py:386`), ref image name per PID (`desk.py:416`), neighbour sampling inside the tick (`desk.py:445`). **S** each *Status 2026-12-20: most fixed; neighbour sampling still runs in desk.tick, only when steady (desk.py:563-573).*

## Tests to add

222. **Full-shot ranges and very short shots for every fix** (hold, walk, pin, smooth, jitter, feet), plus a 2-frame shot through `prepare_people`. This would have caught 1-3. **M**
223. **People: skinned Mixamo/Rigify rigs with Subdivision, mirrored parts, `.001` duplicates.** **M**
224. **Camera tools: `match`, `free_camera`, camera numbers round trip.** **M**
225. **Ready poses, mirror, commit reach.** **M**
226. **Update and recovery: failed cleanup after commit, update with a missing folder, go-back offer loop, installed newer than bundled, JS rollback failure, corrupt journal, help scrubbing of COMPUTERNAME and 8.3 paths.** **M**
227. **`tests/run.py` never runs `test_taskbar` or `test_pilots`.** → use `unittest discover`. **S** *(verified)*
228. **Main process: live socket, `app://` protocol path checks, session store, download cancel mid-body, update decision and IPC guard** (move the guard into a testable function). **M**
229. **Window: call store with a fake room (join/refresh order, room visibility), chat merge and dedupe, router, `errorText`, and dynamic i18n key families.** **M**
230. **Studio flow: make Task/_tick/model reset testable without bpy; draw every page headless with empty, quick-only and broken-report models.** **L**

---

## Suggested order

1. **Today:** items 1-3 (Studio crashes, about 30 minutes together, same kind as 金博士's), 4-7, and 14 (New Year, due in 13 days). Ship them as Studio 0.8.2 and app 1.1.2.
2. **This week:** the rest of P0 (8-20), with tests 222 and 226.
3. **Next:** P1, grouped by area so each release stays reviewable.
4. **Ongoing:** P2-P4 as part of normal work on each file.
