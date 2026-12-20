# Ybtianke Offline Studio

A portable Windows tool for offline taskers: a Blender add-on in a bundled Blender 5.3 that turns a starter .blend into a checked
ZIP, using the client's packer and checker unchanged. The spec is [docs/spec/build-prompt.md](docs/spec/build-prompt.md).

## Studio 0.8.4

- **Choose** can preview a standalone conflicting revision and back up the current folder before switching. Select a shot to restore a previous copy. Linked tasks stay under desktop control.
- **QC frames** navigate findings in order. Enable Alt+Shift+Left/Right or Alt+Shift+J/K in Help → Settings. Review notes can link a frame range. Batch floor previews require independent standard rigs and a shot without cuts.
- **People → Advanced → Inspect motion** measures the chosen frame range. Peak foot clearance, near-floor movement, penetration, wrist and body acceleration, distance to a selected mesh and frame evaluation time are advisory. Select a suggested range to jump and set the editing interval. Review up to six intervals per scan. Compare the flagged frames with the original and rescan after edits.
  - Sliding requires two consecutive steps above 1 cm per frame within 2 cm of the same support. The scan compensates for rigid platform movement. It flags foot penetration beyond 1 cm.
  - Select a solid mesh for hand, chest and hip probes. A release means a hand moved beyond 5 cm after two frames within 2 cm. These estimates sample rig points and assume outward-facing surfaces. Check the video for intentional releases and occlusion.
- **Camera → Framing** highlights a possible mismatch when removing one unique landmark would make the others agree. Remove individual points and review the fit before applying it.
- Saving a rewritten scene withdraws its previous approval. A save without changes can skip writing. Run Final check before delivery. USB and desktop handoff marks use the approved ZIP digest. Existing USB copies are verified before space is reserved.
- **Earlier saves → Back up now** retries a snapshot. New snapshots have a SHA-256 file beside each save. Keep these together when copying jobs. A damaged snapshot with a mismatched digest is refused before replacement. Older saves without a digest still open.

## Build

    python build.py [--zip] [--update]

- Inputs and their hashes are in `pins.json`; a wrong hash stops the build. Nothing is downloaded.
- `shared/packcheck.py` is the pack-and-check module (first written for the website's packing kit).
- `--zip` writes `dist/<version>/Ybtianke-Offline-Studio-<version>.zip` (about 490 MB), the folder taskers get.
- `--update` writes `dist/<version>/studio-update-<version>.zip` (a few MB): the add-on, skills, guide and other small parts, never Blender
  or FFmpeg. It is signed with `private/studio-signing/update-key.secret` (outside this repository).

The version is in `package.json`.

## Signing key for offline updates

`E:\Developing\Model3D\private\studio-signing\update-key.secret` (Ed25519, hex; or set `MODEL3D_UPDATE_KEY`) signs updates. It is not committed and never goes into the tool; the tool holds only the
public half (`PUBLIC_KEY` in `addon/model3d_studio/update.py`). Keep a copy somewhere safe: without it, tools already handed out
can take no more updates and taskers need the whole new ZIP. If it leaks, anyone could make an update the tool accepts.

An update is accepted only when the signature is good, every file has the signed hash, it is for the same Blender and FFmpeg, and
it is newer. The version before stays in `app/previous` ("Go back" under Help, or `studio.bat go-back`). 0.5.0 is the first
version that can take updates. The original 0.5.0 updater does not accept the new library folder.

## Moving to 0.7.0

Extract the full ZIP into a new folder. Close Blender and keep the previous installation as a backup.
Use the full 0.7.0 ZIP for the new launcher and recovery support. Copy jobs (including work), models and finished into the new installation. Leave app/settings in the old folder. Opening a migrated job preserves its working scene and notes and repeats preparation. Previous check records are backed up in work/imported-state.json. Run a fresh full check
for older results before uploading. Choose → Identify → Fix → Finish separates the quick check and previews
from the final render and ZIP verification. When a returned shot conflicts with local work, back up the entire
existing shot folder outside jobs before importing the replacement.

## Repair and handoff

See the [140-item implementation register](docs/recommendations.md) and [field checks](docs/field-checks.md).
Choose allows searching by ZIP name, opening a disposable read-only view and returning to a previous issue.
In Identify, inspect preparation warnings before changing a pose. In Fix, expand Precision, Contact, Timing
or Framing as needed. Use the selected frame range, review both boundaries and discard unwanted previews.
The Windows file lock protects supplied files during editing. A native save over a protected path can fail.
Keep changes in the working copy. An automatic check cannot confirm visual alignment.

Use the following coordinator commands from the extracted installation. Save the shot and close Studio first.

    studio.bat queue PACKAGE
    studio.bat run-queue
    studio.bat review-sheet PACKAGE
    studio.bat handoff

Queue captures a prepared job's saved revision and hashes of both inputs. Requeue to replace a stale entry.
One worker processes the local queue. Missing, busy or changed jobs stay queued. A completed check with
findings leaves the queue for manual work. Check the visual review in Studio before submitting a queued ZIP.
The printable HTML compares the previous automatic repair with the current save at the last marked repair frame.
Without that backup it compares the starter with the saved work. It contains local images and notes.
Only verified client archives appear in handoff/verified.csv. Superseded ZIPs move to jobs/PACKAGE/work/archive.
Local upload marks do not confirm website acceptance.

Optional editing time in Help starts disabled each session. The local summary in app/settings/effort.json
counts consecutive interactions within 30 seconds and resets across background work. Delete that file with Studio
closed to clear the history. No telemetry is sent.

## Ready-made models

`library/` (59 grey models on five shelves: furniture, home, outdoor, vehicles and building parts, with a picture and the size
in metres of each) is made by

    dist/<version>/Ybtianke-Offline-Studio/app/blender/blender.exe -b --factory-startup --python library-src/make_library.py

Every model is built there from simple solids, so nothing of anyone else is redistributed, and each must be a closed mesh (the
script stops otherwise): the client's checker only sees clipping inside closed pieces. In Fix → Room → Ready-made models a
tasker places one with a click on the floor or on what is under the mouse (on a 5 cm grid; Shift places freely), then moves,
turns, scales (the round handle at the top corner) or stretches it with the handles. "My models" holds their own: a .blend, .obj, .fbx, .glb, .gltf or .stl file is read in a scene of
its own (scripts never run) and only one plain grey mesh is kept, in `models/` beside `jobs/`. It never goes into a release.

On the first start (no `practised` in `app/settings/studio.json`) the guided practice opens by itself; `use.py OUT --stop first`
tests that. The UI walkthroughs use a temporary installation with fresh settings and a sample job.

## Clipping, floating and a person out of place

`addon/model3d_studio/contact_fixes.py` has the fixes for the client's three most common complaints. Each is a preview like
the other fixes; nothing is kept until the tasker presses Keep, and Ctrl+Z undoes it.

- Clipping (`penetration`): Fix → People → Body inside a thing measures, frame by frame, how deep the body is inside the thing
  (closed pieces only, as the checker does) and shows the deepest frame. "Move the thing out" moves a thing that stands still,
  with what touches it, the shortest way along the floor so that no frame clips. "Move the person out on these frames" moves the
  person only where they clip, easing in and out. A hand or foot can be moved alone; with two people the other one moves.
- Floating: "Put feet on floor" is the blue button of the card and finds the surface under the feet (a step, a chair seat).
  A thing in the air (`object_floating`) goes down onto what is under it with "Put it on the surface".
- Out of place (`alignment_iou`): Fix → People → Move person on floor, with the video over the model: "Click the feet in the
  video", the arrows or the big circle move the person along the floor for the whole shot or from this frame on.

`tests/test_contact.py` makes each fault, fixes it and runs the client's checker before and after.

## Guide

`guide/` (HTML in both languages, with pictures of the practice shot) is made by

    python tests/screens.py OUT
    python tests/use.py T_L --tools --lang L          for L in zh, en
    python tests/use.py U_L --stop work --lang L      for L in zh, en
    python guide-src/make_guide.py OUT --tools zh=T_zh en=T_en --ux zh=U_zh en=U_en

## Tests

    python tests/run.py [--full]          unit tests in the built folder's Python (--full adds real checks, about 15 minutes)
    python tests/use.py OUT [--tools]     the tool used as a tasker does, in real Blender (--stop first: a new PC)
    python tests/screens.py OUT           pictures of every page
