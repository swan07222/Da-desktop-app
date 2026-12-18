# Studio UI review: too many buttons and fields (2026-12-17)

This review covers the Blender add-on's own screens (`studio/addon/model3d_studio`: `ui.py`, `ui_work.py`, `desk.py`, `editing.py`). It was done by reading the code; nothing was changed.

## The problem in one line

Each step shows every way to do everything at once. A tasker needs about 3 controls on a step; Studio shows 15 to 40. There are three reasons:
- **Duplicates.** The same action appears in two places.
- **Several ways to do one thing.** For example, six ways to look at the video.
- **Many layers of hiding.** The Fix step has tabs, then tool tiles, then a More tools menu, then pages, then an Advanced fold, then drawers. A tool can be in any of these.

## What each screen shows now (worst case)

| Screen | Controls | Where |
|---|---|---|
| Top bar | 4 step buttons, view switch, Video slider, Side by side, Undo, Redo, Language, Stuck? (11), plus Save in Blender's top bar | `ui.py:679-710`, `:1586` |
| Bottom bar | Previous pose, Play, Next pose | `ui.py:1572` |
| 1 Choose | Continue, shot list, Open, Look again, Practise, Skip, and a More fold holding 5 different things: progress, search with 6 filters, read-only view, USB hand-in (one button per stick, plus Show and Done per ZIP), handoff list | `ui.py:884-949`, `desk.py:106-160` |
| 2 Identify | Person 1..n, name field, Another frame, Reference crop, Swap with 1..n, Start / Middle / End, Close picture, Play video, Side by side (again), Add or remove person fold, Advanced checks fold, Help file, main button | `ui.py:1148-1197`, `desk.py:269-299` |
| 3 Fix (People tab) | Go to problems, 3 tabs, person buttons, How (choice field), Save pose, 4 tool tiles, More tools menu, Quick check, Check work, Advanced fold (Ghosts, Add or remove, Earlier saves, and drawers Precision / Contact / Timing, each with its own fields) | `ui_work.py:136-205`, `editing.py:730` |
| 3 Fix (Room tab) | Ready models, Make room, 7 place buttons, More; with an object chosen: Turn left, Turn right, Copy, Drop, Down, At video, Clip fix, Ready models, Next thing | `ui_work.py:247-274` |
| 4 Finish | Notes box, a card per problem (each up to 6 buttons: Fix, Show me, Whole picture, How to, Details, Copy for coordinator), score box, bookmarks (note field, Flag, Intent, a row per bookmark), Review all poses again, Check again, Details | `ui.py:1291-1358`, `:1436-1480`, `desk.py:327` |
| Quick check result | Before/after box, Undo last fix, cards, Manual edit, Check work, Quick check again, Full result, Advanced fold (bookmarks again) | `ui_work.py:546-582` |
| Help | Text size (5 buttons), Guide, Practise again, help file (2 ticks, Preview contents, Make), effort-timing panel, updates (Install, Go back, Look again), versions, keys, locked inputs, Advanced | `ui.py:1483-1541` |

## Recommendations, most impact first

### 1. One check button, not two
Quick check and Check work sit side by side on Fix, Finish and the quick-check result (`ui_work.py:161-162`, `:575-578`; `ui.py:1300`, `:1317-1318`). People can't tell them apart. Instead:
- Run the quick check by itself after each fix (it already runs on "fix" presses).
- Leave a single **Check** button that does the full check.
- Remove "Quick check again", "Full result" and "Manual edit" (Manual edit is just going back to step 3).

**Removes:** about 4 buttons on each of three screens.

### 2. Problem cards: one card at a time, two buttons each
Today every card shows up to 6 buttons, and all cards show at once. Instead:
- Show the **current** card only, with "Problem 2 of 5" and Previous/Next.
- Each card gets **Fix** (the one-click fix, blue) and **Show me**.
- How to, Details and Copy for coordinator go into one "More about this" fold.
- "Whole picture" only appears while zoomed in, which it already does. Make it the same button as Show me, so it toggles between the two.

**Removes:** a 5-problem list drops from about 30 buttons to 4.

### 3. Identify: one way to look at the video
Six controls do overlapping jobs:
- Another frame, Reference crop, Start / Middle / End (`desk.py:282-292`)
- Play video, Side by side (`ui.py:1182-1184`)

Keep **Side by side** (on by default in Identify) and **Play**. Move the frame pickers into one "Frame" dropdown under Advanced. Replace "Swap with 1..n" (one button per person) with a single **Swap with…** menu.

The bilingual developer lines "Declared → observed. You can continue." and "Resolve before packing · …" (`desk.py:274-279`) belong under Advanced checks, not on the main screen.

### 4. Fix step: tools follow the problem
Today a tool can be in a tab, a tile, the More tools menu, a page, the Advanced fold or a drawer: six levels. Instead:
- **When a problem card is open**, show its one fix and only the 1–2 tools that solve it. `fitting_tools()` already knows which those are.
- **When no card is open**, show the 4 tiles and More tools, as now.
- **Merge** the Advanced drawers (Precision, Contact, Timing) into the pages of More tools, so there is one place to look. Today they sit in a separate fold with its own fields (`cm`, target, How).
- **Room tab:** the 7 place buttons (floor, wall, box, stairs, table, chair, bed) become one **Add object ▾** menu.
- **Room tab, object chosen:** keep Turn (left/right in one row), Down and Delete. Move Copy, Place at video and Clip fix into the More menu.

### 5. Top bar: 11 controls → 6
- Keep: the 4 steps, Undo/Redo, Help.
- Merge the view switch, Video slider and Side by side into one **View ▾** popover.
- Move Language to Help → Settings. It is changed once, not every shot.
- Rename "Stuck?" to **Help**, because the page it opens is called Help.

### 6. Choose: hand-in is a main task, not "More"
- The USB hand-in is the last step of the job, but it is buried in More next to search and read-only view (`ui.py:931-948`). Show it as its own box, **Ready to hand in (n)**, only when there is something ready.
- Replace the per-ZIP **Show** and **Done** with one ✓ per row. Show folder goes in the row's menu.
- Search and its 6 filters already appear only for lists over 8 shots. Replace the 6 filter buttons with one dropdown.
- "Look again" is drawn up to 3 times on Choose (`ui.py:892`, `:917`, `:923`). Draw it once, at the bottom.
- "Practise" shows in the first-time box and again at the bottom (`:902`, `:927`). Show it once.

### 7. Bookmarks appear in two places
The note field with Flag, Intent and the bookmark rows appears on Finish (`ui.py:1351`) and again in the Advanced folds of Fix and Quick check (`editing.py:738`, `ui_work.py:580`). Keep it in one place: a small **Notes (n)** fold on Finish. Remove "Intent" unless reviewers use it; the code has it as a second kind of flag.

### 8. Help page: split it
Help is one long page with 20+ controls (`ui.py:1483-1541`). Split it into four folds:
- **Help:** Guide, Practise again, Make a help file.
- **Settings:** Text size, Language.
- **Updates.**
- **About:** versions, keys, Full Blender.

Also on the Help page:
- The effort-timing panel (`desk.effort_panel`) is a measuring tool for the team, not help. Move it behind Advanced and keep it off by default.
- The two help-file ticks (video and .blend) are on by default. Hide them in the fold's Preview contents.

### 9. Smaller cleanups that also cut controls
- **Undo last fix** (`ui_work.py:569`) does the same as Undo in the top bar and Ctrl+Z. Remove it, or show it only as a link in the before/after box.
- **Not handed in** (`ui.py:1037`) undoes a hand-in with no confirmation. Move it into the row's menu and ask first.
- **"Retry save"** (`ui.py:734`) sits at the top of the side strip, while the "NOT SAVED!" alert sits in the top bar. Put one "Not saved · Retry" in the top bar only.
- **Stub buttons** "This button is not connected yet" (`ui.py:540`, `stub()`). Remove them.

### 10. Move the inline zh/en pairs
About 25 labels are written inline as `desk.op(..., '中文', 'English')`: `desk.py` throughout, `ui.py:732`, `:734`, `:1352`, `:1511`, `:1559`, and `ui_work.py`. Move them into `texts*.py`. The labels look the same afterwards. The point is that the duplicates and dead texts become visible, and Korean becomes possible.

## Result if all of the above is done

| Screen | Now (worst case) | After |
|---|---|---|
| Top bar | 11 | 6 |
| Choose | ~20 + More fold | ~6, plus Hand in when ready |
| Identify | ~18 | ~6 |
| Fix | ~20 + 3 levels of folds | ~8, tools follow the problem |
| Finish (5 problems) | ~40 | ~8 |
| Help | 20+ in one page | 4 folds |

## Suggested order

1. Merge the two checks into one (#1) and show one problem card at a time (#2). These cut the most controls.
2. Clean up Identify (#3) and the top bar (#5).
3. Make Fix follow the problem (#4). This is the biggest change, so test it with the practice shot.
4. Do the rest: Choose hand-in, bookmarks, Help, the stray buttons and moving the inline texts.

Each item needs a pass over the guided practice: its steps point at buttons by key, for example `coach_target()` returns `check_work`, `show_me` and `keep` (`ui.py:814-835`). Run `python studio/tests/run.py` after each change.
