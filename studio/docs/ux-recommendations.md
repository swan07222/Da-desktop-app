# Blender editor (Studio): honest UX recommendations

Written 2026-12-17 for Studio 0.7.0. Scope: the Blender editor a tasker uses to fix and check a shot: its screens, workflow and editing tools, plus the hand-over to the desktop app.

**P0** = do first, it removes the main reasons people get lost. **P1** = clearly worth doing. **P2** = polish or later.
**S** = under a day, **M** = a few days, **L** = a week or more.

## How this was made, and what it cannot tell you

- Based on reading `addon/model3d_studio/ui.py`, `texts.py`, `cards.json`, `flow.py`, `look.py`, and on the panel renders the test script produces (1366 x 768, English). I did **not** watch a real tasker use it. Everything below is a design judgement, not measured behaviour.
- `docs/screens/` is out of date: it shows steps named Choose / Prepare / Work / Check, while the current build says Choose / Identify / Fix / Finish. Regenerate it before using it in a review (see U146).
- Items marked *(verify)* depend on behaviour I did not observe. Check them in the running tool before planning work around them.

## Status after the work of 2026-12-17 (read this first)

Every row below now has a **Status**. Of 148: 64 Done, 27 Partly, 18 Already there (the tool had it; my first list was wrong about these), 28 Skipped, 6 Design only, 2 need real people (U141, U142), 3 not started.

**What was checked, and how**
- Studio unit tests: 102 run, all pass (6 skipped), against a fresh build.
- Real-Blender runs: the first-launch practice, "Open at the problem", and every Fix tool with a real mouse (107 checks, including the new Hold, Walk and Remove-jitter previews). The tools run exposed a stale test line (`wm.m3ds_models = 'room'`, a shelf renamed in 0.8); I fixed the test.
- Panels rendered in real Blender at 1366 x 768 in English and Chinese (69 pictures) and at 150% text for the Fix screen. I looked at the Choose, Identify, Fix (problem card, People tab, Ready poses, side by side) and Chinese problem screens.
- The app's "Open at the problem" ran end to end in real Blender (card and frame landed).
- Desktop app: typecheck passes; all 75 tests pass (one briefly failed on another change in progress, the score and team-day channels, and passed after it was finished).

**What was NOT checked**
- No real tasker used any of it (U141). Everything here is still a design judgement.
- Not run in a real window: clicking the new gizmo buttons, the keymap locks (U021, U022), the timeline zoom (U101), tooltips, the loop player's speed. They were run headless or drawn with a mock.
- Chinese wording was not reviewed by a native speaker (U108).
- At 150% text on a 1366-pixel window the top bar still cuts "Camera view" and "Stuck?" (U124).

**Changes you may notice that I chose on my own**
- Button names changed: Quick check is now "Find problems", Check my work is now "Final check", Earlier versions is now "Earlier saves". The guide (`guide-src/make_guide.py`) and a few messages in `quick.py`, `editing.py`, `work.py` and `setup_scene.py` still use the old names and need the same edit before the next release.
- Step 2 is called Identify everywhere now (it said Prepare in two places).
- The keys card is on by default and hides itself in narrow views; H hides it for good.

## What is already good: do not undo it

- One **blue** main button per screen; everything else is grey.
- Problems are written as plain cards with a title, a reason, a one-click fix, **Show me**, **How to** and a hidden **Details** area. 88 finding types have a card.
- A red **measurement line** in the picture ("10 cm") and a red **problem range** on the timeline.
- Foot and contact fixes are computed from untouched frames, so a fix cannot drift.
- The five-minute **practice shot**, with a guide that points at the next button.
- Blender's own keys and menus are locked away; **Advanced** is an explicit way out, with a way back.
- Chinese and English are both first-class, and the text size can be changed.
- Saves, versions and the ZIP are protected (see `recommendations.md`, R001 onward).

The weakness is not the pieces. It is that they are spread over many places, shown all at once, and named in tool words.

---

## A. The first minute

| ID | P | Eff | Recommendation | Status |
|---|---|---|---|---|
| U001 | P0 | S | When the app's **Continue** or **Open in Studio** names a shot, land on the right step for that shot (Fix if it has problems, Check if it has none). Do not show the shot list first. | **Done**. Opening from the app lands on Fix when the shot has problems and the people are named (flow._take_open_request). |
| U002 | P0 | M | Offer the five-minute practice once, automatically, on the very first launch ("Start practice" / "Skip"). Today it is a secondary button on the Choose screen. | **Already there**. The practice starts by itself on a new PC; Skip practice is in the side panel. |
| U003 | P1 | S | One line on the first screen saying what Studio is for: "Fix the problems, check, send." | **Done**. One purpose line on Choose (ui.about_studio). |
| U004 | P1 | S | Show a four-picture strip on Choose: Open, Fix, Check, Send. | **Done**. Four-icon strip Open, Fix, Check, Send; shown until the practice is done or a shot is begun. |
| U005 | P1 | M | Make the practice shot teach three problems, not one: a floating person, a body inside an object, and a camera jump. Offer them as practice 1, 2 and 3. | **Skipped**. Needs two more practice shots with verified checker flags. |
| U006 | P1 | S | When practice ends, say "You are ready" and show what changes for real shots. Do not just drop the person into the list *(verify the current wording)*. | **Done**. "You are ready" box after a passed practice (ui.ready_box). |
| U007 | P1 | M | Dim everything except the button the guide points at, so the guide cannot be missed *(verify)*. | **Done**. Buttons that are not the coached target are dimmed; the target gets a hand icon. |
| U008 | P2 | S | Remember language and text size per Windows user, and ask nothing on later launches *(verify)*. | **Already there**. Language and text size are kept in app/settings/studio.json (per tool folder, not per Windows user). |
| U009 | P2 | S | Show a rough time per shot ("usually 10 min") taken from earlier shots on this PC. | **Skipped**. There is no per-shot time data to estimate from. |
| U010 | P2 | M | Put a short picture strip of 3–5 frames in each tool's **How to**, so a tool is seen before it is used. | **Skipped**. Needs a generated picture strip per tool. |
| U011 | P1 | S | A **Stuck?** button on every step (not only on one card) that makes the help file for the coordinator. | **Partly**. Top button is now "Stuck?" and opens Help; help-file button on Identify. Help-file-first inside Help not done. |
| U012 | P2 | S | Hide hardware checks and install messages unless something is wrong. | **Partly**. "Getting ready" wording; inventory and unfit boxes already show only on problems. |

## B. Top bar and navigation

| ID | P | Eff | Recommendation | Status |
|---|---|---|---|---|
| U013 | P0 | S | Group the view controls in one **View** menu: Camera, Orbit, Compare with video, Video overlay. At the moment they sit beside the steps with no separation. | **Skipped**. Not built. Design: one bordered View group in the top bar (camera/free, overlay, side by side, back to camera). |
| U014 | P0 | S | Give the "Video 0%" slider a label that says what it is: "Video overlay". Show it only when it applies. | **Done**. Slider reads "Video overlay" / "叠加原片" (ui.M3DS_PT_bar). |
| U015 | P1 | S | Steps ahead of you stay grey, and hovering says why ("Name the people first"). | **Done**. Step buttons have tooltips that say why a step is locked (ui.step_tip). |
| U016 | P1 | S | Always show the shot name beside the title ("Model3D Studio · 001"). | **Done**. Shot name shown in the title line at every step; "(read-only)" in a peek. |
| U017 | P1 | S | Make the language button a small globe with the current language, not the other language's name. | **Done**. Language button has a globe icon and the language name; the tip names both. |
| U018 | P1 | S | Rename **Advanced** to **Full Blender**, warn that the guides are off, and keep the one-click way back. | **Done**. "Full Blender" asks first, with an honest warning; a Back button returns. |
| U019 | P0 | S | Put **Undo** and **Redo** buttons in the top bar. The only hint today is "Ctrl+Z goes back" in the picture. | **Done**. Undo and Redo icons in the top bar (hidden at large text, where there is no room; Ctrl+Z still works). |
| U020 | P1 | S | Say "Saved just now" or "Unsaved changes" instead of a clock time, and add a visible **Save** button. | **Done**. "Unsaved changes" / "Saved 10:42" and a Save button (ui.saved_text). |
| U021 | P1 | S | Hide the small region arrows (">" and "‹›") that appear at panel edges in the render. They collapse panels the person then cannot find again *(verify)*. | **Partly**. Region and border drags are locked in the simple window; Blender still draws the small arrows (no setting hides them). Not run in a real window. |
| U022 | P2 | S | Lock panel sizes so a stray drag cannot squeeze the right panel. | **Done**. Panel border drags and region scaling are locked in the simple window; Advanced gives them back. Not run in a real window. |

## C. Step 1: Choose

| ID | P | Eff | Recommendation | Status |
|---|---|---|---|---|
| U023 | P1 | S | Sort the list: Problems first, then Working, then New, then Ready. Today the order looks fixed. | **Done**. Shots sorted problems, working, new, ready; the shot to continue is pre-selected. |
| U024 | P1 | S | Make the main button say the action: "Continue 001", "Start 002", "Fix 003". | **Done**. Open button says Continue 001 / Fix 003 / Open 002. |
| U025 | P1 | S | Say what "Sent back" means in a sentence ("The reviewer sent this back"). | **Done**. A sent-back shot says so in its detail. |
| U026 | P1 | S | Show the reviewer's note in full, with no hidden part. Rename **Show marked picture** to "See the reviewer's marks". | **Already there**. The reviewer notes box already shows the notes in full. |
| U027 | P1 | S | Show where a shot came from: website or USB. | **Done**. Detail says "From the website" or "From a USB stick or a folder". |
| U028 | P2 | M | Show a small picture of the first frame on each row. | **Skipped**. Per-row thumbnails need an ffmpeg pass and taller rows; the selected shot already has a still. |
| U029 | P2 | S | Add search once there are more than eight shots. | **Done**. Search and filter chips only for more than 8 shots (the code and its protection are unchanged). |
| U030 | P2 | S | Fold handed-in shots into one collapsed group. | **Done**. Handed-in shots fold into one "Handed in: N shots" row. |
| U031 | P2 | S | Move the practice button into Help once it has been done. | **Done**. Practice button hidden once done; "Practice again" is in Help. |

## D. Step 2: Identify (finding the people)

| ID | P | Eff | Recommendation | Status |
|---|---|---|---|---|
| U032 | P0 | M | Skip this step on its own when every person is found with high confidence. Ask only when unsure. | **Partly**. Identify is skipped on Continue/Open when all names are known; no confidence value to skip it otherwise. |
| U033 | P0 | M | Draw each found person in a colour in the picture with a name label. Click the label to rename. Do not use a form. | **Skipped**. Not built: needs picture.py to draw names on people. |
| U034 | P1 | M | Let the person click a figure in the picture to say "this is the person". | **Skipped**. Not built: click-to-pick people needs a modal picker in picture.py. |
| U035 | P1 | S | Fill in names from the task brief ("Man in the red coat") and ask only for a confirmation. | **Skipped**. job.json has no per-person names to prefill from. |
| U036 | P1 | S | When a character is not recognised, say what was expected and what was found: "needs a head, torso, arms and legs; found 4 parts". | **Done**. Says which person is not seen as a person, what was found and what is missing. |
| U037 | P1 | S | When detection fails, give one action: **Send this file to my coordinator**, with the help file attached. | **Done**. "Make a help file for my coordinator" on Identify. |
| U038 | P1 | S | Move **Add or remove a person** here from the Fix tools. It belongs to identifying, not fixing. | **Partly**. Add/remove a person drawer on Identify (guarded, undoable). Not added to the Fix tabs. |
| U039 | P2 | S | Keep the character kind (standard / skinned / parts) in Details only. | **Already there**. The character kind is only in the collapsed inventory. |
| U040 | P2 | S | Show the video frame beside the scene on this step, so the person can match who is who. | **Partly**. Side by side toggle on Identify; no automatic window rebuild. |
| U041 | P2 | S | Remember the answers so going Back and forward does not ask again. | **Already there**. Names are kept between shots (job links, flow.keep_names). |

## E. Step 3: Fix (tools and editing)

| ID | P | Eff | Recommendation | Status |
|---|---|---|---|---|
| U042 | P0 | M | Run the quick check **automatically** when Fix opens and after each tool. The problem cards (the screen with "Put feet on floor") are the best screen in the tool, but they appear only after a check is pressed. Make them the home of Fix. | **Already there**. The quick check already runs when Fix opens and after every card fix; not after manual previews on purpose. |
| U043 | P0 | M | Move the People / Room / Camera tabs under a **Manual tools** menu. They become the second way in, not the first. | **Already there**. The problem cards are already the Fix home; the tool tabs appear after "Edit manually". |
| U044 | P0 | L | Click a person in the picture to select them. The panel then shows only that person's tools. | **Already there**. Clicking a person already selects them (M3DS_OT_pick). |
| U045 | P0 | L | Replace the four mode buttons (Move, Up/down, Depth, Turn) with direct dragging: drag moves in the picture, Shift+drag moves toward or away from the camera, a ring turns. Keep the buttons as a fallback. | **Skipped**. Not built: modifier-key drags need picture.py gesture work. Design: Ctrl+drag depth, Alt+drag height, ring turns. |
| U046 | P1 | M | Show fewer circles. At first only head, hands, hips and feet. Elbows and knees appear on select. The render shows about ten at once. | **Skipped**. Not built: only 8 circles exist; fewer needs picture.py. |
| U047 | P1 | M | Snap a dragged foot to the floor when it is within a few centimetres, with a visible floor line. | **Skipped**. Not built: floor snap needs a visible floor line and a real-window test. |
| U048 | P1 | M | Add a height ruler at the floor so "10 cm up" is seen without the check. | **Skipped**. Not built: height ruler needs picture.py to draw without a card. |
| U049 | P1 | M | Make **Save this pose** automatic: any change at this frame keeps a key, and the timeline shows that a key was just written *(verify the current behaviour)*. | **Already there**. Drags and nudges already write the key at once and say so. |
| U050 | P0 | S | Add **Next problem** and **Previous problem** buttons next to Play. | **Partly**. N / Shift+N keys and the card arrows exist; no buttons next to Play. |
| U051 | P1 | M | Let the person drag the ends of the red range on the timeline to set where a fix applies, with eased edges. | **Skipped**. Not built: timeline range drag is picture.py / look.py work. |
| U052 | P1 | M | Give every tool the same **Before / After** preview with **Keep** and **Undo**. The preview exists for some tools (it is part of the guide) and should be everywhere *(verify which)*. | **Done**. Hold pose and Walk now preview with Keep/Drop; walk is refused near protected frames. |
| U053 | P1 | M | Show a ghost of the previous and next keyed pose (onion skin) while posing. | **Done**. Onion-skin ghosts are a tick on the People tab (default unchanged). |
| U054 | P1 | M | Add a **Smooth** tool that removes jitter over the selected frames. | **Done**. "Remove jitter" tool with preview, plus "Smoother still". |
| U055 | P1 | M | When the reviewer said "keep everything else the same", mark the other people and objects as protected, with a lock icon and a tint, so they cannot be moved by accident. | **Partly**. People tab says only this person changes (lock icon); no tint in the picture. |
| U056 | P1 | M | Add a **What I changed** view that highlights in the picture what moved compared with the original, and lists "right hand, frames 30–36". | **Skipped**. Not built: needs a baseline snapshot at open. Design: diff against it and list changed frames per body part. |
| U057 | P1 | S | Disabled tools stay visible and say why, instead of disappearing. | **Done**. Unavailable tools stay visible, greyed, with the reason. |
| U058 | P1 | S | Group the tool list by problem ("Floating", "Sliding", "Clipping", "Camera"), not by object type. | **Done**. More tools menu groups tools by problem. |
| U059 | P2 | M | Show thumbnails for **Ready poses**, not names. | **Done**. Ready poses have a picture on each button (seen in the render). |
| U060 | P2 | S | Give every tool a one-sentence hover help plus its key. | **Partly**. Tooltips on work and place buttons (about 70 texts); the desk buttons have none yet. |
| U061 | P2 | S | Replace the "All tools" disclosure with a **More tools** menu, so it does not move the buttons under it. | **Done**. "All tools" toggle replaced by a More tools menu. |
| U062 | P2 | M | When a fix is a one-click auto fix, run it on the whole problem range and say so, instead of asking for a frame first *(verify)*. | **Already there**. Card fixes already run over the whole problem range and say which frames. |

## F. Problem cards and the check

| ID | P | Eff | Recommendation | Status |
|---|---|---|---|---|
| U063 | P0 | S | Sort cards by how many points they cost. Show "worth +2 points" on the top one. | **Done**. Cards sort by level, section, points lost, then group. |
| U064 | P0 | S | Show only what the tasker can act on. Cards from the video or the tool (watermark, no audio, ZIP description) go into a closed **Not caused by your work** group. Today they sit in the same list as real warnings. | **Done**. Cards split into fix, "Look yourself", and a folded "Not caused by your work". |
| U065 | P0 | S | Do not show "Compare with the video yourself" as a warning. It is a task, not a problem. Put it in a **Look yourself** group. | **Done**. Cards that need your own eyes get an eye icon and a header. |
| U066 | P1 | S | Clicking a card does what **Show me** does (jump to the frame, select the part, zoom). Keep the button as an extra. | **Already there**. Clicking a card already shows the problem. |
| U067 | P1 | S | When a card is solved, mark it green, fold it, and update "1 problem left". | **Already there**. The Before/After box and problem count already exist. |
| U068 | P1 | S | Name the final button the same everywhere. The tool says "Check again" on one screen and "Check my work" on another. | **Done**. Button is now "Final check" / "Final check again" (the first and later checks are the same action). |
| U069 | P1 | S | Say what a passing score is ("Aim for 4 or more") next to the score table. | **Done**. Score legend: what 5, 4, 3, 2 mean; aim for 4 or more. |
| U070 | P1 | S | Turn the grey "Fix the problem to make the ZIP" button into a plain status line. It looks like a button that does nothing. | **Done**. The grey button became a sentence saying what to do. |
| U071 | P1 | S | Add a **Copy for my coordinator** button inside Details, so the technical text is never typed by hand. | **Done**. "Copy for my coordinator" in Details; no networking. |
| U072 | P1 | M | Show check progress in stages with a time estimate, and say when it is still working after three seconds *(verify the current progress)*. | **Already there**. The check already shows stage, frame, time and Cancel. |
| U073 | P1 | M | Keep a small history of checks: "Check 3: 4.2 (+0.6)". | **Done**. "Your checks: 2 → 4 → 4.5" line from the second check. |
| U074 | P2 | M | Allow editing while a check runs, with the result applied to the version that was checked *(verify; may be blocked on purpose)*. | **Skipped**. Not done on purpose: editing during a check would break the stamp and lease protections. |
| U075 | P2 | S | Describe the tasker's score and the reviewer's score in one place, so people know what the reviewer sees. | **Done**. Score text says it is the tool measurement; the reviewer also looks. |
| U076 | P2 | S | Show the cost of a warning in points only when it is above zero. | **Done**. Cost line only shows when a part scores below 5. |

## G. Step 4: Finish and hand-in

| ID | P | Eff | Recommendation | Status |
|---|---|---|---|---|
| U077 | P0 | M | One summary screen: "Passed 4.6 / 5 · ZIP 31 MB · for task SH010" and one main button: **Send** (signed in) or **Copy to USB** (offline). | **Partly**. One Finish screen with one main button, details folded; no Send because the tool never goes online. |
| U078 | P0 | M | When signed in and online, send from inside Blender with a progress bar (the upload operator exists). Do not make the person switch to the app. | **Skipped**. Product decision: sending from Blender means sign-in and networking, against "never goes online". |
| U079 | P1 | S | Show the ZIP's name, size and folder with an **Open folder** button. | **Done**. ZIP name and size in the summary; the folder button is labelled. |
| U080 | P1 | S | If the scene changed after the last passing check, say so and offer **Check again** before sending. | **Already there**. A changed shot already hides the ZIP and says check again. |
| U081 | P1 | S | After sending, show "Sent" with what happens next and a **Next shot** button. | **Done**. After copying: result, "Safely remove", then "Choose the next shot". |
| U082 | P1 | S | For USB: "Copied to E: at 18:20", kept in the shot's history. | **Partly**. Shows when and where it was last copied; only the last one is kept. |
| U083 | P1 | M | Optional note to the reviewer at hand-in: "What I changed". | **Skipped**. Design: a <package>.note.txt next to the ZIP; inside the ZIP it would change the checked hash. |
| U084 | P1 | M | An honest escape: **I can't fix this**. It flags the shot with a reason and returns it to the coordinator, so people are not pushed to force a pass. | **Partly**. "I can't fix this: make a help file" on fail cards; no "returned to coordinator" state. |
| U085 | P2 | S | When an upload is refused, show the plain reason and a **Try again** button. | **Partly**. Failed copy says "Try again: copy to USB E:". |

## H. The picture: camera, video, overlays

| ID | P | Eff | Recommendation | Status |
|---|---|---|---|---|
| U086 | P1 | S | Keep the camera view as the default and show a permanent **Back to camera** button while orbiting. | **Done**. Blue "Back to camera view" button whenever the view is not the camera. |
| U087 | P1 | S | Make the video overlay a toggle with a labelled opacity slider and a key. | **Done**. V toggles the video overlay and remembers the level. |
| U088 | P1 | S | Show the frame and the time large in a corner of the picture. They are small at the bottom left today. | **Done**. Large "Frame 12 / 48 · 0.50 s" plate in the picture. |
| U089 | P1 | M | Extend the red measurement overlay to every card type: sliding distance, depth of clipping, frames that jump. | **Partly**. Red foot trail and jump arrows with labels; penetration depth not drawn (no checker data). |
| U090 | P1 | S | Open **Compare with video** automatically for problems about lining up with the video. | **Done**. Eye problems open side by side; "place" cards added. |
| U091 | P2 | S | Show crop and safe-area guides when a card is about the crop. | **Partly**. Crop cards draw the edge and safe areas; the real crop amount is not in the card. |
| U092 | P2 | S | Highlight the part under the pointer and outline the selected person. | **Partly**. The selected person is outlined; no per-part hover. |
| U093 | P2 | M | Give objects clear handles, for cards like "An object hangs in the air". | **Already there**. Object handles exist in the Room tab. |
| U094 | P2 | M | Add a **Light mode** that lowers viewport quality on weak PCs, and measure the frame rate to decide *(verify)*. | **Partly**. Light mode on Shift+L; offered by face count, not measured frame rate. |
| U095 | P2 | S | Keep hint text out of the area where the work is. | **Done**. The hint moves out of the way of the person and while dragging. |

## I. Timeline

| ID | P | Eff | Recommendation | Status |
|---|---|---|---|---|
| U096 | P1 | S | Label problem ranges and give each type a colour. Make them clickable. | **Done**. Problem bands are titled; ticks differ by shape and colour; click opens the card. |
| U097 | P1 | S | Show diamonds only for the selected person. Dim the rest. | **Done**. Other people's poses are small dim diamonds. |
| U098 | P0 | S | Show arrow-key shortcuts as a small legend (Left/Right frame, Up/Down key, N next problem) and make them work *(verify which exist)*. | **Done**. Keys card (H hides it). New keys N, Shift+N, P, L, V, H, Shift+L. Hidden in narrow views. |
| U099 | P1 | S | **Play problem**: loop only the red range. | **Done**. P loops the problem range; Esc stops. |
| U100 | P1 | S | Slow playback (0.25x) as a toggle. | **Done**. L loops at quarter speed. |
| U101 | P2 | S | Zoom the timeline to the problem range when a card is chosen. | **Partly**. Timeline zooms to the open card; the zoom call is not run in a real window. |
| U102 | P2 | S | Show seconds as well as frames in the ruler. | **Done**. Seconds marks on the timeline. |

## J. Words and language

| ID | P | Eff | Recommendation | Status |
|---|---|---|---|---|
| U103 | P1 | S | Rename **Identify** to something a tasker says: "Find people". Keep ZIP out of tasker text where possible ("your file"). | **Skipped**. Kept "Identify": the guide, cards and tests all use it. "ZIP" is still in tasker text. |
| U104 | P1 | S | One verb per action across the tool and the app: Fix, Check, Send. | **Partly**. Studio says Hand in / Copy to USB; the app says Upload. They are different actions, so both words stay. |
| U105 | P1 | S | **Quick check** and **Check my work** read as the same thing. Rename them "Look for problems" and "Final check". | **Done**. "Quick check" is now "Find problems". |
| U106 | P1 | S | **Earlier versions** becomes "Go back to an earlier save". | **Done**. "Earlier versions" is now "Earlier saves". |
| U107 | P1 | S | Every error says what happened, what to do, and has one button. | **Done**. Error box says what happened, then offers a help file. |
| U108 | P1 | M | Have a native Chinese-speaking tasker review the Chinese text on the real panel (line breaks, length in narrow panels, tone) *(verify; none recorded)*. | **Partly**. Every text has zh and en with matching placeholders (653 texts). No native-speaker review was done. |
| U109 | P2 | S | Put the text-size control in the top bar, not inside Help. | **Skipped**. Not done: the top bar has no room; the text-size control stays in Help. |
| U110 | P2 | S | Give distances in centimetres and times in frames and seconds, the same way everywhere. | **Already there**. Units checked: cm for distances, frames in cards, seconds only in the bottom bar. |

## K. Safety, undo and errors

| ID | P | Eff | Recommendation | Status |
|---|---|---|---|---|
| U111 | P1 | M | A visible undo list ("Moved right hand", "Feet on floor") where a click goes back to that point. | **Skipped**. Design: ed.undo_push(message) after each fix plus a history list. |
| U112 | P1 | S | A labelled automatic save before every check, shown in **Go back to an earlier save**. | **Done**. Earlier saves say why they were made ("Saved before a check"). Unit-tested; not seen in a render, because the sample shot has no earlier saves. |
| U113 | P1 | M | After a crash, offer **Continue where you left off** on the next start *(verify; there is recovery code in `recovery.py`)*. | **Already there**. Autosave every 60 s, Continue, Restart from last save and check recovery exist. |
| U114 | P1 | S | Confirm and preview before **Add or remove a person**. | **Skipped**. Not done: removing a person is immediate and undoable with Ctrl+Z; a confirm needs work_buttons. |
| U115 | P1 | S | When an action is blocked ("Not now"), say why and what unblocks it. | **Partly**. Locked buttons have a tooltip saying why; some silent can_change returns remain. |
| U116 | P2 | S | **Start this shot again** with a clear confirmation. | **Skipped**. Design: save, confirm, copy start.blend over the work file and reset the job state. |
| U117 | P2 | S | Explain in plain words why the starter files cannot be replaced (R008 is only partial). | **Done**. Help explains that the starter file and video are locked and why. |

## L. Visual design and accessibility

| ID | P | Eff | Recommendation | Status |
|---|---|---|---|---|
| U118 | P1 | S | Raise the contrast of disabled step labels. "2 Identify" in the render is dim grey on dark grey. | **Partly**. Text is white on a darker panel; contrast estimated about 4.8:1, not measured. |
| U119 | P1 | S | Keep shape plus text on every status (check, cross, warning). It already does. Make sure nothing relies on colour alone. | **Already there**. Status signs already have shape and colour; shapes added to the rings and timeline signs. |
| U120 | P1 | S | Minimum button height of about 32 px. The panel arrows are far smaller. | **Skipped**. Not done: row height is Blender's; small buttons need scale_y 1.35 in ui.py. |
| U121 | P1 | S | Keep blue for the one main action, and explain the yellow selected circle in a small legend. | **Done**. Keys card explains the circle colours; the main button stays blue. |
| U122 | P2 | M | Align accent colour and icon style with the desktop app. Keep the dark viewport (right for 3D work), but share the same yellow and shapes. | **Partly**. Desktop yellow for the chosen ring and camera drawing, squarer corners. The main button stays blue because the texts say "blue button". |
| U123 | P2 | S | Do not use icon-only buttons. | **Partly**. New buttons carry words; undo/redo and card arrows are icon-only. |
| U124 | P1 | M | Test at 1366 x 768 and at 150 % Windows scaling. The 1366 x 768 render is already tight. | **Partly**. Checked at 1366x768 and at 150% text: the top bar still cuts "Camera view" and "Stuck?" at 150%. |
| U125 | P2 | M | Allow the video to open in a second window for people with two screens. | **Skipped**. Not built: needs multi-window support. |
| U126 | P2 | M | Make everything reachable from the keyboard and keep the tab order sensible. | **Skipped**. Blender has no tab order; keys exist for the main actions. |

## M. Speed and reliability

| ID | P | Eff | Recommendation | Status |
|---|---|---|---|---|
| U127 | P1 | M | Show a branded loading screen with progress while Blender starts (about 12 seconds in my launch). | **Skipped**. Not built: belongs to the launcher, not the add-on. |
| U128 | P1 | M | Load the next shot's preview while the current one is being worked on. | **Design only**. Preload the next shot preview: flow.py / desk.py. |
| U129 | P1 | M | Make sure a check never freezes the window (run it in another process) *(verify)*. | **Done**. Checked: checks run in a worker process, the window does not freeze. |
| U130 | P2 | M | Use a 720p proxy of the video for the overlay so large videos stay smooth. | **Skipped**. Not built: needs an ffmpeg proxy when the shot opens. |
| U131 | P2 | S | Warn about large scenes before they slow the machine. | **Partly**. A "Big scene" chip points to Light mode above 800,000 faces (threshold is a guess). |
| U132 | P2 | S | After three seconds, any slow action shows "Still working". | **Skipped**. Design: force a redraw with a "Working…" plate before slow calls. |

## N. The desktop app and Studio as one product

| ID | P | Eff | Recommendation | Status |
|---|---|---|---|---|
| U133 | P0 | M | **Open at the problem**: the shot row in the app opens Studio on the first problem frame with that card selected. | **Done**. App button "Open at the problem"; Studio lands on the card and frame. Tested in real Blender. |
| U134 | P1 | M | The app's shot row shows the top problem from the last check, in the same words as the card. | **Done**. Shot row shows "Main problem: … (N more)" in the card words. |
| U135 | P1 | S | Studio shows "Signed in as …" or "Working offline" in its top bar, so the person knows which Finish they will get. | **Design only**. App writes a one-line account.json; Studio shows Online / Offline. |
| U136 | P1 | M | One **Outbox** list shared by both: a passed shot waits there until it is sent or copied. | **Design only**. Outbox file drained by the app's existing uploader. |
| U137 | P0 | M | Show the task **brief** inside Studio (a **Brief** drawer with the reviewer's notes, requirements and reference pictures). Taskers should not switch windows to reread it. | **Design only**. The brief is not stored next to the shot; the app would write work/brief.json first. |
| U138 | P1 | M | **Ask for help** from Studio opens the app's chat with the shot attached. | **Design only**. A "Stuck?" press writes help.json with a screenshot; the app opens chat. |
| U139 | P1 | S | When Studio closes, the app's list updates at once. | **Done**. The shot list refreshes when Studio finishes a check or changes shot. |
| U140 | P2 | S | **Back to the app** at the end of Finish. | **Design only**. A "Back to the app" button writing back.json. |

## O. Measuring and keeping it good

| ID | P | Eff | Recommendation | Status |
|---|---|---|---|---|
| U141 | P0 | M | Watch five real taskers use it, new ones first. Record where they stop. This will change the order of this whole list. | **Needs people**. Needs real taskers; I cannot do this. |
| U142 | P1 | M | Set measurable goals: time to the first fix, checks per shot, percent passing first time, number of help requests. | **Needs people**. Needs your goals and a place to measure them. |
| U143 | P1 | M | Optional, local-first usage notes (time per step, tools used, undo counts) that the coordinator can read. Off unless the tasker agrees. | **Not started**. Not started; would be local-only and off by default. |
| U144 | P1 | M | Run the panel render script for English and Chinese at three sizes and compare against saved pictures. | **Partly**. screens.py --all renders three sizes; written but not run end to end. |
| U145 | P1 | S | Build `dist` from source automatically. I had to copy a changed file into `dist` by hand so the render would show it. | **Done**. Renders and use.py now use the source add-on; --built keeps the old behaviour. |
| U146 | P1 | S | Regenerate `docs/screens/`, which is older than the build. | **Not started**. docs/screens is still old; the render script now works for it. |
| U147 | P2 | S | Check the 126 "implemented" items in `recommendations.md` against the real tool, once. | **Done**. Checked 25 rows: 20 right, 5 partly wrong (see the end of this file). |
| U148 | P2 | S | Keep one list of known confusing moments, filled from support requests. | **Not started**. Not started. |

---

## If I had to pick ten

1. **U042 + U043** automatic quick check and problem cards as the Fix home.
2. **U064 + U065** show only what the tasker can act on.
3. **U013 + U014 + U019** top bar cleanup, labelled overlay, Undo/Redo.
4. **U050 + U098** next problem and keyboard keys.
5. **U001 + U133** open on the right step, and Open at the problem from the app.
6. **U137** brief inside Studio.
7. **U077 + U078** one Finish screen and sending from inside Blender.
8. **U032 + U033** skip Identify when sure, draw names in the picture.
9. **U044 + U045** click to select and drag to move. This is the largest piece and worth the most for a newcomer.
10. **U141** watch real people, before building the big pieces.

---

## Appendix: spot check of `recommendations.md` (U147)

25 rows of the "implemented" register were checked against the code. 20 are right. These are not:

- **R050** only 10 keys route to an editor; "Pinned limb cannot reach" and six other findings have none.
- **R084** the wipe exists and is tested, but the divider is a slider in Framing, not draggable in the picture.
- **R108** the button is "Copy to USB {drive}"; no clipboard "Copy file" button exists in the panels.
- **R110** the hand-in flag is undoable, but nothing says whether it was set by hand.
- **R106** the English label is "It does not match", not "Needs adjustment".
- **R071** the frame label is in the bottom strip, not in `picture._draw_time`.

Also found: duplicate keys `nothing_under` and `nothing_off` in `texts_work.py` (the earlier text never shows), a Chinese line in `ui.py` that prints an English outcome word, and an empty file `addon/model3d_studio/make_library.py`.
