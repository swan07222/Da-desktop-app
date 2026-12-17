Build prompt: Model3D Offline Studio
Paste everything below the line into a new Claude Code session opened in E:\Developing\Model3D\website.

Build Model3D Offline Studio: a portable Windows tool that lets a tasker with no internet and little Blender experience turn a generated starter .blend into a checked ZIP ready to upload.

Who uses it
Offline taskers. Their PC may never be online. They are Blender beginners and may not have admin rights.
They receive shots on a USB stick or over the local network: the original video plus a basic generated .blend (rough characters, room and camera).
They correct that file. They do not model from scratch.
A coordinator with internet downloads the jobs from the site and uploads the finished ZIPs.
Read first
tools/tasker-kit/ (current command-line kit) and backend/scripts/tasker-kit.js (builds its ZIP)
tools/验收标准/white-model-three-skills-*/white-model-reference-pack (packer) and white-model-script-qc (checker, QC 0.9.7): both SKILL.md files and their references/
white-model-script-qc/scripts/vendor/qc/: score.py (what fails a package), geom.py (thresholds), scenedoc.py (how a character is recognised), package.py (declarations)
frontend/public/tools/model3d_export.py (existing add-on: scaffold, add actor, checks)
backend/src/modules/qc/index.js (the same check on the server) and backend/src/modules/workbench/routes/offline-batch/ (batch download and upload)
docs/00_index.md, docs/02_pitfalls.md
The working tree has uncommitted changes that are not yours. Do not revert, reformat or commit them.

Facts already tested on 2026-12-12 (Windows 11, Blender 5.3.0)
Blender 5.3's own Python is 3.13 and already contains numpy and zstandard. The packer and the checker both run on it. No Python install and no pip are needed.

The checker uses FFmpeg's -vsync option. FFmpeg 9.0.2 removed it. The checker then only warns decode_failed and silently skips the picture checks. Ship an FFmpeg build that still accepts -vsync, pin its version and hash, and test the option at start-up.

The packer refuses a .blend whose Blender series differs from the installed one (5.2 file, 5.3 Blender). Starter files and the shipped Blender must be the same series.

The site's base model frontend/public/models/character-base.blend gives 0 recognised characters in QC, so actor_links always fails. Its parts are named actor02__物理_head, 物理_torso and have no root object. After parenting the ten parts of each person to an empty named 人物_A / 人物_B and renaming them 人物_A_躯干, 人物_A_头, 人物_A_左大臂 and so on, QC found both people. With actor_links added, the package passed with 4.5.

The packer's rebuild script can be tested offline too: passing its SHA-256 as --approved-script-sha256 ran the rebuild comparison and passed. The current kit does not do this, yet rebuild_failed and rebuild_mismatch score 0.

For a 2-second, 48-frame test clip, packing took 33 s and checking with rebuild took 10 s.

Outline alignment needs a person-segmentation cache and PyTorch. Without it the checker says alignment_unverified, which does not block. Do not ship PyTorch in version 1. Give the tasker a visual overlay instead and say plainly that this part was checked by eye only.

A simple IK rig passes the packer and QC. Tested: root empty 人物_A, one armature, bones pelvis, chest, head, upper_arm.L/R, forearm.L/R, thigh.L/R, shin.L/R, non-deforming controls master, hand_ik.L/R, foot_ik.L/R, and one box mesh per bone with an Armature modifier. Only the hips and one hand were keyed. All ten body parts were read, contact and motion were checked, the rebuild matched exactly, and the score was 4.5. The only warnings were alignment_unverified and decode_failed (fact 2).

Machine score: four parts (package 20%, contact 30%, movement 25%, scene and camera 25%) start at 5. Any warning caps its part at 4, any failure caps it at 2. One failed rule class caps the total at 2, two or more at 1, and a missing file or failed rebuild gives 0. The total is rounded to the nearest half. With only alignment_unverified, the formula gives 4.75, shown as 5.0; one more warning in any other part gives 4.5.

Easy posing and scene building (decided)
Characters. Use one standard IK rig based on fact 8, with the base model's look. The tasker sees seven large handles only: body, hips, chest, head, hands, feet (hands and feet in pairs). Lock and hide everything else.

Starter files should be generated with this rig. For older files with loose parts, offer "Make easy to pose": build the rig, copy the movement at the key poses, compare it with the original on every frame, and keep the original when the difference is too large. Say which one is used.
Pose on key frames only, usually every 6 to 12 frames and at each change of direction. Blender fills in the rest.
Pin a foot or hand for a frame range. "Walk along a line" makes steps with pinned feet. Ready poses: stand, sit, kneel, lie, walk, run, reach, hold, fall.
Mirror, copy, hold and shift in time; ghost of the previous and next pose; coloured timeline marks for problem frames.
Automatic pose from video is a later experiment. It must stay optional and needs its own offline test first.
Environment. Parts are placed by clicking on the floor and resized by dragging faces, with snapping so nothing floats.

"Make room" (width, depth, height, doors, windows), outdoor ground, stairs, ramp, bed, sofa, chair, table, counter, car, tree, wall, plain box. Each is a simple closed mesh in metres.
Append copies from a bundled library; never link. Linked libraries, object-level collection instances, physics, simulation caches and custom Python drivers cannot be rebuilt by the packer. Block or convert them when added, not at packing time.
Give everything a person stands or sits on a real surface with a margin beyond the feet.
Match the camera by dragging floor and wall lines over the video. Keep camera shift at 0.
Score panel. Always show the four parts, the current score and what each warning costs. Separate "you can improve this" from "comes from the original video" and "a person must compare this". Never hide or suppress a finding to raise the score, and never describe a 5.0 as proof that the picture matches.

Before the final check, show the overlay at every key pose and ask the tasker to confirm position, pose and camera. This covers what alignment_unverified leaves open.

Tech stack (decided)
Interface and tools: Python add-on on the Blender API (bpy, gizmos, modal operators). No Electron, Qt or web server.
Blender: one pinned version, currently 5.3, the same for the generator, taskers and server.
Packer and checker: the client's scripts in separate processes on Blender's Python, with its bundled numpy and zstandard.
Video: pinned FFmpeg and FFprobe that accept -vsync.
Job data: JSON files in the job folder. No database.
Tests: unittest run in background Blender, plus the project's Node tests for the build and site parts.
Architecture (decided)
A Blender add-on inside a portable Blender, not a separate desktop app. The tasker stays in one window.
Starting it: Start Model3D.bat opens the bundled Blender with its own portable settings folder, offline mode on, and the add-on enabled. It must work from a path with spaces and Chinese characters, without admin rights, and must not touch another Blender on the PC.
The packer and checker run as separate processes with Blender's bundled Python, so the window never freezes. Use a modal timer for progress, with a working Cancel that ends the whole process tree.
The checker stays byte-for-byte the client's. Never copy, edit or re-implement its rules or thresholds. If -vsync or anything else is incompatible, pin the tool version instead of patching the checker.
Move the logic in make_package.py into a module shared by the command line and the add-on. Do not keep two copies.
Model3D-Offline-Studio/
  Start Model3D.bat
  READ-ME-FIRST.txt        one page, Chinese and English
  app/blender/             pinned portable Blender
  app/ffmpeg/              pinned ffmpeg + ffprobe
  app/skills/              packer and checker, unchanged
  app/addon/model3d_studio/
  app/version.json         tool, Blender, FFmpeg and QC versions, file hashes
  jobs/                    put job folders or batch ZIPs here
  finished/                only ZIPs that passed
Source in tools/offline-studio/. Add npm run offline-studio to build the folder and a ZIP from pinned local inputs, checking hashes. Do not commit Blender or FFmpeg binaries. Include their licence files and source links, since the bundle redistributes GPL software.

Job folder
One folder per shot, named by its package name:

p0a1b2c3d_t001-1/
  job.json
  start.blend
  target/original.mp4
  review/notes.txt, mark-1.jpg     only for a fix
job.json: schema version, package name, whether it is a fix, Blender series, fps, frame count, width, height, character count, required QC version, minimum tool version, SHA-256 of start.blend and the video, reviewer notes.

Validate it. Treat it and the .blend as untrusted: no path may leave the folder, and open with auto-run scripts disabled.
start.blend is never overwritten. Work in work/<package>.blend.
If job.json is missing, still accept today's batch ZIP layout and read the facts from the video.
The screen: one panel, four steps
Large buttons, plain words, Chinese and English switch. Show only the current step. Hide technical details behind "Details". Put normal Blender menus behind "Advanced".

1. Choose a shot. List jobs with status: new, working, problems, ready. For a fix, show the reviewer's notes and marked frames first.

2. Prepare (automatic, one click). Open a working copy, then:

set resolution, fps and frame range from the video
show the original video behind the camera with an opacity slider
give every character a recognised root and part names without moving anything (compare world matrices before and after)
ask "Who is this?" for each character while highlighting it in the view, and save the answers with the job
report what the starter file lacks: camera, floor, characters
3. Work. Only the tools needed:

pick a person, then a body part; move, rotate, "Save this pose"
previous and next pose; copy pose; mirror pose
"Put feet on floor" for this frame or a chosen range; "Sit on surface"
smooth a jump between two chosen frames
add or remove a person, box, floor, stairs; match the camera
overlay, side-by-side and wireframe view; compare at the current frame
automatic saving and the ten latest versions, with "Go back to an earlier version"
4. Check and finish. Two levels:

Quick check: export the scene data and run the client's own geometry module on it, without rendering. Label it "quick check, not the final result".
Full check: pack, name the people, run the full checker with the rebuild test, then place the ZIP in finished/. Only approve the hash of the rebuild script the tool itself has just generated; never a script that came with a job.
A ZIP reaches finished/ only when the site's rule holds: machine_status == "passed". If the checker mended the package in a copy, deliver that copy. Any interruption, missing result or skipped check is "not finished", never "passed".

Look and behaviour of the interface
Use docs/specs/offline-studio/ui-mockup.html as the target for layout, wording and order. Match its structure, not every pixel: Blender draws its own buttons.

How to build it in Blender

Ship a Blender application template: its own start-up layout, theme and key map. It shows only the steps bar, 3D view, one side panel and the timeline. All other editors, menus and toolbars are hidden until "Advanced" is switched on, and one button returns to the simple layout.
Use standard Blender panels and operators for buttons and fields, with scale_y for large ones. Use gizmos for body handles. Draw only hints, frame marks and measurements with the gpu and blf modules.
Scale with Blender's interface scale. Check 1366x768 at 100% and 1920x1080 at 100%, 125% and 150%.
Layout

Steps bar on top: Choose, Prepare, Work, Check. Done steps have a tick and can be reopened.
The 3D view takes most of the window. The side panel shows the current step only. The timeline shows poses as diamonds and problem frames as a red band with an edge, so colour is not the only sign.
One blue main button per screen: the next thing to do. If it cannot be used, its text says why.
Look

Calm dark grey, one blue for actions, and green, amber, red only for status. Always pair a status colour with a word or sign.
Text 14 px or larger with contrast of at least 4.5:1. Buttons 40 px high or more.
No decoration, no gradients, no animation except progress.
Words

Short, common words: "Save this pose", not "Insert keyframe"; "Feet on floor", not "Snap to surface". Use one name for each thing everywhere.
Chinese and English, switched in place without a restart. Check that the longer text of either language fits.
Messages say what happened and what to do next. Error codes and paths go under "Details".
Safety and comfort

Everything can be undone. Saving is automatic and the last save time is visible.
Handles grow under the mouse; a hidden handle behind the body can still be picked. Wrong clicks on locked parts show a hint and change nothing.
A long task shows the stage, time passed and Cancel. The window stays usable or clearly says it is busy.
The first start offers a five-minute practice shot: one foot to fix, then check and make a ZIP. It can be skipped and repeated from Help.
Keys are optional: Space play, Left/Right one frame, Up/Down next pose, Ctrl+Z undo, Ctrl+S save.
Build these screens early with sample data and show me screenshots from real Blender, in both languages, before connecting the tools.

Problem cards (the main feature)
Turn every checker finding into a card: what is wrong, why it matters, where, and what to do. Example: "Person A floats 12 cm above the floor, frames 33 to 38."

Buttons: Show me (jump to the frame, select the part, frame it in the view), Fix it (only when a safe fix exists), How to (short steps with a picture), Check again.

Finding	Card action
actor_links	Ask who each person is
no_character	Set up names and roots
meta_*, mapping_undeclared, manifest_incomplete, package_structure	Pack again; tasker does nothing
fps_mismatch, frames_mismatch, res_mismatch, vfr, letterbox_mismatch	Take settings from the video and render again
contact	Go to worst frame; offer "Put feet on floor"
no_ground	Offer to extend or add a floor
person_jump, limb_snap, limb_turn	Go to frame; offer to smooth between neighbours
camera_jump, camera_zoom_jump	Show camera keys around the frame; offer to smooth
scene_camera_missing	Choose or add the camera
alignment_iou, alignment_unverified	Open the overlay at sampled frames
footage_*	Not the tasker's fault: restore the job's original video; if it still fails, make a help file
rebuild_failed, rebuild_mismatch	Name the object or feature; make a help file
any other id	Show the checker's own message; never hide it
Read frame numbers and objects from the raw report data, not by parsing sentences when a field exists. Keep the map in one data file with both languages. Add a test that lists every finding id in the checker source and fails if one has neither a card nor the fallback.

Rules for Fix it: preview first, one Undo step, change only the stated frames and parts, never delete a person or object to pass, never alter the original video, never change a threshold. Run the check again afterwards and show before and after. Fixes the tasker must judge (movement, camera) always ask first.

Easy to support without internet
Start-up self-test: files and hashes, Blender series, FFmpeg -vsync, free disk space, write access, GPU fallback. Each failure says what to do.
"Make help file": a small ZIP with versions, logs, report and settings. Leave out the video, the .blend and personal folder names unless the tasker ticks them.
Offline update: drop studio-update-x.y.z.zip into the folder. Verify its signature with a public key shipped in the tool, keep the previous version, offer "Go back". Update add-on and skills without replacing Blender.
Crash recovery: reopen the last autosave and resume an unfinished check.
Small modules: jobs, setup_scene, pose_tools, checks, cards, packing, ui, texts. UI code contains no rules.
Site changes
Add start.blend and job.json to each new shot in offline-batch/batch-zip.js. The batch ZIP currently contains only the video. First find out where the generated files come from; if the repo has no generator, define the storage place and upload route and ask me before inventing one.
Make new base models and generated files follow the recognised names and roots. Keep the old base model working through step 2.
Put a download link on the offline page, for workers and staff only, as for the current kit. Clients must not get it.
Show the QC version required by the site, so old tools are noticed before upload.
Check which FFmpeg the server's checker uses: with version 9 the server skips the picture checks as well.
Follow the project's rules: text in both locale files, OpenAPI updated, frontend build output included, docs updated.

Order of work
Spike. Portable folder on a PC or clean Windows user with no Python and no network: pack and check one real generated file. Report size, time and any failure. Stop and tell me if this fails.
Shared pack/check module, job folder, start-up test, full check, finished ZIP.
Prepare step and problem cards with Show me.
Safe fixes, pose tools, quick check.
Site changes.
Help file, offline update, guide with pictures.
After each stage show me the result and wait. Do not commit or push unless I ask.

Done means
With the network adapter off, on a clean Windows user without admin rights, Python or FFmpeg, a beginner takes a starter file to a passed ZIP using only the panel.
The local result matches the site's check for at least ten real packages, including five bad ones: same pass or fail and same failing ids. List any difference.
Tests with deliberately broken files cover floating feet, a missing floor, a one-frame jump, no character root, wrong fps, wrong Blender series and an unsupported feature. Each gives the right card.
Cancel, power loss, full disk, read-only folder, Chinese paths and long paths lose no work.
The tool makes no network connection; verify with a monitor.
Three beginners try it. Record where they stop or ask for help, and fix those points.
Report honestly what you tested and what you did not.
