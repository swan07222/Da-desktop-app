# Studio 0.7.0 implementation register

126 implemented · 4 partial · 4 pilots · 6 awaiting field evidence

Implemented means a code path or automated test exists. It does not mean every scenario has been observed in production. Partial entries describe the remaining limits. Pilots are developer experiments or opt-in coordinator commands. Field items need data, equipment or participants outside this checkout. See [field checks](field-checks.md) for inputs and procedures.

The Studio modules below live in [addon/model3d_studio](../addon/model3d_studio/). The [test suite](../tests/) and [portable build](../build.py) exercise the workflow.


## Protect the supplied work

fixes.py, versions.py, jobs.py, storage.py, flow.py

| ID | Priority | Recommendation | Status | Implementation or remaining work |
|---|---|---|---|---|
| R001 | P0 | Compute foot corrections from untouched frame transforms. | Implemented | fixes._raise samples the original channel on every frame before writing keys. |
| R002 | P0 | Stage a selected snapshot before saving can rotate the history. | Implemented | versions.bring_back stages the chosen file before retaining the current scene. |
| R003 | P0 | Tie the last pass to the saved scene, actor links, source video and checker version. | Implemented | Job.stamp covers file metadata, identification, repair mode, local installation and QC version. |
| R004 | P0 | Verify the ZIP against its recorded digest before copying or handing it off. | Implemented | upload.finished_zip hashes on handoff and checks the byte count. |
| R005 | P0 | Publish the checked archive and result record as a matched pair. | Implemented | storage.publish records intent and recover_delivery reconciles the final file by hash. |
| R006 | P0 | Retire superseded ZIPs from the active handoff folder while keeping a recoverable archive. | Implemented | storage.reconcile retires and restores matching files in work/archive. |
| R007 | P0 | Keep undecided previews out of committed saves, including Ctrl+S. | Implemented | work.preview holds a Windows read lock on saved work. Studio saves also check preview state. |
| R008 | P0 | Enforce starter immutability across the panel and Advanced view. | Partial | storage.Lease denies replacing either input on Windows. Native Save As shows an error instead of redirecting. |
| R009 | P0 | Block a second writer on the same shot and offer a read-only view. | Implemented | The writer lease covers scene and state. Choose opens an independent temporary copy. |
| R010 | P0 | Stop navigation when work or names cannot be saved. | Implemented | flow.keep_names and save report failures and block a switch. Retry is on the panel. |

## Receive new and returned jobs

jobs.py, desk.py, ui.py

| ID | Priority | Recommendation | Status | Implementation or remaining work |
|---|---|---|---|---|
| R011 | P0 | Assemble nested packages and reviewer attachments before publishing a shot folder. | Implemented | jobs.import_zip stages a complete batch including matching notes and review images. |
| R012 | P0 | Show a revision conflict when a new batch contains an existing package. | Implemented | Conflicts remain under jobs/.incoming for inspection. Applying a replacement still takes a manual folder swap. |
| R013 | P0 | Carry the repair flag through imports of standalone repair archives. | Implemented | The repair suffix creates a review job even without a separate note. |
| R014 | P0 | Separate incoming source files from locally generated state and check history. | Implemented | Job.open_copy keeps imported state for recovery and resets preparation and approval on migration. |
| R015 | P1 | Make Continue my last shot the primary action when unfinished work exists. | Implemented | desk.resume uses last_shot and the saved issue identity. An absent issue falls back to the first. |
| R016 | P1 | Show the selected shot’s video still on Choose with its package ID and duration. | Implemented | desk.tick extracts the preview on a worker and checks the selection before publishing it. |
| R017 | P1 | Offer filters for Returned, In progress, New, Blocked and Ready. | Implemented | Choose groups both broken and failed jobs under Blocked. |
| R018 | P1 | Search by full package ID and copied ZIP filename. | Implemented | desk.filter_shots normalizes a repair filename and selects an exact match. |
| R019 | P1 | Give each reviewer note a status and an optional linked frame range. | Implemented | desk.review_notes saves per-line status and an optional interval in the job. |
| R020 | P1 | Open reviewer marks inside the comparison view alongside the matching frame. | Implemented | The mark viewer uses a frame in the filename or a linked note. Unmapped marks need manual alignment. |

## Prepare a rough scene

desk.py, flow.py, people.py

| ID | Priority | Recommendation | Status | Implementation or remaining work |
|---|---|---|---|---|
| R021 | P1 | Collapse successful preparation checks into a single expandable line. | Implemented | ui.prepare collapses passed checks behind the inventory toggle. |
| R022 | P1 | Compare declared timing, dimensions and character count against observed media and scene data. | Implemented | desk.audit compares the declared fields with the probe and discovered cast. |
| R023 | P1 | Show beginning, middle and ending reference frames when scene and video lengths differ. | Implemented | Identify offers three same-frame samples if the original lengths differ. |
| R024 | P1 | Let the tasker mark a shared event in the video and scene to diagnose an offset. | Implemented | Timing records paired event frames and computes a previewable offset. |
| R025 | P1 | Show the outlined actor beside a crop of the reference at the same frame. | Implemented | desk.show_frame crops the reference using the projected actor bounds. |
| R026 | P1 | Offer another clear frame when a person is hidden or off screen. | Implemented | flow.seen_best omits the current frame on request. |
| R027 | P1 | Let taskers swap two mistaken identities in one action. | Implemented | Swap exchanges both names and refreshes the checked revision. |
| R028 | P1 | Report which rigs were preserved or converted and offer a comparison for uncertain cases. | Partial | The inventory records conversion and peak deviation. Restore with backup applies to the entire pre-conversion scene. |
| R029 | P1 | Flag unsupported features as soon as preparation finishes and after returning from Advanced. | Implemented | desk.audit runs during preparation and return from Advanced. |
| R030 | P2 | Offer a scene inventory for a missing floor, wrong active camera or unidentified person. | Implemented | The inventory has refresh and camera, floor and person shortcuts. |

## Organize the editor around repairs

ui.py, ui_work.py, cards.py, work.py

| ID | Priority | Recommendation | Status | Implementation or remaining work |
|---|---|---|---|---|
| R031 | P1 | Rename the four stages Choose, Identify, Fix and Finish. | Implemented | The two language dictionaries and the guide use the four stage names. |
| R032 | P1 | Keep quick-check findings in Fix and reserve Finish for review and delivery. | Implemented | Quick findings open in Fix. Finish shows a separate delivery action. |
| R033 | P1 | Open the first blocking issue with the camera framed on its subject. | Implemented | work.quick_check calls Show me on real shots. Practice retains the guided action. |
| R034 | P1 | Group overlapping reports by person, body part, time and cause. | Implemented | cards and ui.related group related findings and preserve the detailed reports. |
| R035 | P1 | Display a compact issue position and explicit next and previous controls. | Implemented | The issue counter and previous and next controls use the grouped list. |
| R036 | P1 | Use a single prominent action that changes with the current state. | Implemented | ui_work.deciding and the guided card choose the main button by state. |
| R037 | P1 | Keep the current issue visible when opening a manual editing tool. | Implemented | The return-to-issue button shows the active range on the manual tab and its subpages. |
| R038 | P1 | Separate required fixes, suggestions, source problems and visual review. | Implemented | The issue sections distinguish tool, source, visual and editing problems. |
| R039 | P1 | Give taskers a way to flag a visual mismatch when automated checks are clean. | Implemented | Visual bookmarks retain the actor, note, frame and resolution status. |
| R040 | P2 | Keep camera and room editing available as secondary tools while a pose issue is active. | Implemented | The manual editor exposes People, Room and Camera with a route back to the issue. |

## Make corrections easy to judge

guard.py, fixes.py, work.py, ui_work.py

| ID | Priority | Recommendation | Status | Implementation or remaining work |
|---|---|---|---|---|
| R041 | P1 | Distinguish the worst reported frames from the entire proposed edit range. | Implemented | First, Issue and Last are separate jumps in the decision panel. |
| R042 | P1 | Measure the actual maximum displacement from the untouched scene. | Implemented | guard.run measures evaluated displacement before and after the foot change. |
| R043 | P1 | Name what moves before applying a fix. | Implemented | The decision panel names the actor, limb or object and gives the range. |
| R044 | P1 | Keep the playhead, camera and zoom fixed when switching Before and After. | Implemented | fixes.Preview.swap restores animation and transforms at the same playhead. |
| R045 | P1 | Play the affected range with a few frames of context on both sides. | Implemented | editing.run_loop pads the range by three frames and clamps to a known cut. |
| R046 | P1 | Offer a smaller range when a correction affects good neighboring movement. | Implemented | Recompute selected range restores the original pose before running the change again. |
| R047 | P0 | Verify protected frames, other actors and camera transforms before accepting an automatic change. | Implemented | guard.run compares transforms throughout the shot and automatically rejects unsafe changes. |
| R048 | P1 | Compare issue identities after a quick check, including new regressions. | Implemented | cards.new_findings compares identities and severity instead of totals. |
| R049 | P1 | Keep a one-click Undo last fix beside the recheck result. | Implemented | Undo last fix restores before-fix.blend and rechecks only if the saved revision still matches. |
| R050 | P1 | Explain a failed suggestion and offer the next manual tool. | Implemented | ui_work.said routes floor, reach, range and camera failures to a corresponding manual editor. |

## Improve character posing

picture.py, pose_tools.py, editing.py

| ID | Priority | Recommendation | Status | Implementation or remaining work |
|---|---|---|---|---|
| R051 | P1 | Label the active handle by body part and actor side. | Implemented | The hovered handle names the anatomical side and body part. |
| R052 | P1 | Separate overlapping handles with short leader lines and allow cycling between them. | Implemented | picture offsets crowded handles. Next handle cycles through the available controls. |
| R053 | P1 | Give the active character strong contrast and dim the other handles. | Implemented | Only the selected person exposes handles. The active control has a distinct color. |
| R054 | P1 | Provide distinct controls for screen movement, depth and height. | Implemented | Precision offers screen-horizontal, depth and height controls. |
| R055 | P1 | Add small centimeter nudges and a configurable fine-adjustment step. | Implemented | Numeric centimeter steps use the standard undo path. |
| R056 | P1 | Display the active edit scope near the cursor before dragging. | Implemented | The hover label includes the current reach setting. |
| R057 | P1 | Let the user protect a correct limb while adjusting the torso. | Implemented | editing.keep_pins checks reach and restores an unreachable move. |
| R058 | P2 | Blend a ready pose into selected body parts only. | Implemented | Ready poses can preserve either the upper or lower body. |
| R059 | P2 | Support partial mirroring from a chosen source side. | Implemented | Partial mirroring can target a single arm or leg while preserving the remaining channels. |
| R060 | P2 | Offer an elbow or knee direction control only when the limb bends incorrectly. | Implemented | Select Wrong bend on a particular limb to expose elbow or knee direction controls. |

## Repair contact and interactions

editing.py, desk.py, fixes.py

| ID | Priority | Recommendation | Status | Implementation or remaining work |
|---|---|---|---|---|
| R061 | P1 | Show left and right foot clearance independently as editing hints. | Implemented | Measure foot clearance reports separate gaps. |
| R062 | P1 | Let the tasker choose the intended support plane or object. | Implemented | Contact can restrict the surface query to a chosen object. |
| R063 | P1 | Suggest whole-body correction for a uniform offset and limb adjustment for one bad foot. | Implemented | The gap comparison suggests a body move or a single foot. Official QC remains unchanged. |
| R064 | P1 | Offer an explicit airborne or intentional reach annotation. | Implemented | Intentional is a persistent visual annotation and leaves the checker findings visible. |
| R065 | P1 | Visualize a planted foot’s path relative to its support. | Implemented | Relative trails transform a limb path into the support coordinate system and label endpoints. |
| R066 | P1 | Pin a single sole over a selected stance interval with visible transition limits. | Implemented | A single-foot pin or foot preview uses the stance interval. Check the displayed boundaries. |
| R067 | P2 | Anchor a hand or foot to a moving prop in its local coordinates. | Implemented | A local point is transformed into world coordinates and baked to the selected limb each frame. |
| R068 | P2 | Support separate left and right stair surfaces. | Implemented | Contact keeps independent left and right targets. |
| R069 | P2 | Offer a seat preview with hip height, foot placement and a side view. | Implemented | Preview seat contact reports hip height, gaps and a side view for inspection. |
| R070 | P2 | Add a local hand-to-prop contact guide for holding objects. | Implemented | Use limb or Use point captures the local anchor. The trail shows per-frame drift. |

## Edit motion without losing timing

editing.py, guard.py, picture.py

| ID | Priority | Recommendation | Status | Implementation or remaining work |
|---|---|---|---|---|
| R071 | P1 | Show the selected frame and elapsed video time together. | Implemented | The timeline shows current frame and elapsed time relative to the scene start. |
| R072 | P1 | Separate saved poses, detected problems, reviewer marks and protected frames into timeline lanes. | Implemented | The timeline separates pose diamonds, problems, reviewer markers and protected frames. |
| R073 | P1 | Add previous and next problem navigation distinct from pose navigation. | Implemented | Issue navigation is independent of the pose keys. |
| R074 | P1 | Zoom the timeline to the current problem and provide a whole-shot return. | Implemented | Timeline zoom targets the issue interval. All restores the full view. |
| R075 | P1 | Display two neighboring pose silhouettes for the active part only. | Implemented | picture.sample_neighbors projects evaluated meshes for the selected part at adjacent saved poses. Unsupported parts fall back to stick figures. |
| R076 | P1 | Stop smooth, hold and shift operations at known cut boundaries by default. | Implemented | Cut markers and known QC boundaries constrain previews, holds, shifts and playback. |
| R077 | P1 | Protect approved key poses during smoothing. | Implemented | Protection persists in work state and blocks an overlapping smooth. |
| R078 | P1 | Preview a timing shift with its affected keys and collision choices. | Implemented | Timing previews a list of changed keys and rejects or skips occupied frames. |
| R079 | P2 | Add quarter-speed and half-speed review that preserves video synchronization. | Implemented | Quarter and half speed advance the scene frame and video together. |
| R080 | P2 | Show a motion trail for the selected wrist, ankle, head or camera. | Implemented | Trails show spikes with direct frame jumps. |

## Match the camera and reference

editing.py, picture.py, work.py, camera_numbers.py

| ID | Priority | Recommendation | Status | Implementation or remaining work |
|---|---|---|---|---|
| R081 | P1 | Offer a camera lock while editing people or props. | Implemented | Camera lock blocks the Studio camera operators. Advanced Blender retains native controls. |
| R082 | P1 | Synchronize pan and zoom in side-by-side comparison. | Partial | The single-view comparison aligns two panes. Independent split editors do not fully share pan and zoom. |
| R083 | P1 | Add a temporary reference-only view that restores the prior opacity. | Implemented | The video-only toggle restores its previous opacity. |
| R084 | P1 | Add a movable wipe between the model and reference. | Implemented | The current-frame wipe uses a GPU overlay with a draggable divider. |
| R085 | P1 | Provide an outline-only comparison with adjustable line contrast. | Implemented | Wireframe comparison supports a configurable line color. |
| R086 | P1 | Help identify camera errors before moving several actors. | Implemented | Projected world landmarks provide a common reference before moving actors. |
| R087 | P1 | Reject unstable camera-line inputs with a specific correction hint. | Implemented | Short lines are rejected with the line number. Ambiguous perspectives are rejected by the matcher. |
| R088 | P1 | Preview camera matching at the start, selected frame and end before baking. | Implemented | The camera preview exposes the start, original frame and end. |
| R089 | P2 | Audit camera cuts and show the actual camera used at the current frame. | Implemented | The framing drawer shows the current camera and marker assignments. |
| R090 | P2 | Offer manual landmark matching for camera position and focal length. | Implemented | A perspective fit uses four or more manually entered points and rejects unstable residuals. |

## Correct rooms and props

scene_tools.py, models.py, editing.py, library-src/validate.py

| ID | Priority | Recommendation | Status | Implementation or remaining work |
|---|---|---|---|---|
| R091 | P0 | Catalog the actual Blender mesh name after import. | Implemented | Model metadata records the mesh name Blender actually assigned. |
| R092 | P1 | Ground the kitchen, bush and car models and declare wall-mount offsets separately. | Implemented | The library validator checks the catalog, mesh set, thumbnails and grounding with a wall-mounted exception. |
| R093 | P1 | Replace a rough box with a library model while preserving its footprint and facing. | Implemented | Replace uses the selected footprint, facing and base height. |
| R094 | P1 | Allow moving a supporting surface with the actor or props resting on it. | Partial | Carry previews independent static props and standing standard rigs. Animated platforms and seated support require manual work. |
| R095 | P1 | Show the placement surface and projected footprint before clicking. | Implemented | The placement overlay shows the footprint and raycast surface. |
| R096 | P1 | Add align-to-wall and align-to-neighbor actions for rotated rooms. | Implemented | Align flush uses the target orientation and local bounds. |
| R097 | P1 | Preserve shared geometry when resizing one instance. | Implemented | scene_tools.stretch separates shared mesh data before resizing. |
| R098 | P1 | Preview imported scale with explicit meters, centimeters and millimeters. | Implemented | Personal imports show staged dimensions using the chosen unit. |
| R099 | P1 | Process personal model imports in a disposable Blender process with cancellation. | Implemented | A disposable background Blender imports the source and allows cancellation before approval. |
| R100 | P2 | Add search, favorites and recently placed models to the catalog. | Implemented | The catalog includes text search, favorites and recent placements. |

## Verify and hand off the right result

shared/packcheck.py, checks.py, storage.py, upload.py, work.py

| ID | Priority | Recommendation | Status | Implementation or remaining work |
|---|---|---|---|---|
| R101 | P0 | Make the final check fail safely on contradictory or partial checker output. | Implemented | checks.judge and packcheck reject partial or contradictory passes. |
| R102 | P0 | Check that the same scene and source revision are current when the long check finishes. | Implemented | The checker compares the initial revision before publishing and checks for cancellation. |
| R103 | P1 | Explain which checks quick mode leaves out beside its result. | Implemented | Quick feedback explains the checks left for the final run. |
| R104 | P1 | Cover every required key pose and the last frame in visual review, grouped into manageable sets. | Implemented | work.look_frames includes distinct keys and boundaries with ten-pose progress groups. |
| R105 | P1 | Invalidate visual confirmations when the reference, camera or visible geometry changes. | Implemented | Confirmation signs include the video digest, camera projection and evaluated geometry. |
| R106 | P1 | Offer Matches, Needs adjustment and Cannot tell during manual comparison. | Implemented | Cannot tell leaves an unconfirmed frame and a visible local flag. Needs adjustment opens editing. |
| R107 | P1 | Separate checker status, visual review and archive readiness on Finish. | Implemented | Finish separates the checker outcome, visual flags and current ZIP state. |
| R108 | P1 | Show the package ID, revision, file size and direct Copy ZIP action on Finish. | Implemented | A current real result shows package, revision, size and copy action. Practice cannot deliver. |
| R109 | P1 | Export a coordinator handoff list beside the unchanged client ZIPs. | Implemented | Verified CSV exports are separate from client archives. |
| R110 | P2 | Label the uploaded flag as a manual record and keep the undo action visible. | Implemented | Upload marks are manual records and can be undone from Choose. |

## Build a reliable offline application

build.py, update.py, recovery.py, storage.py, helpfile.py

| ID | Priority | Recommendation | Status | Implementation or remaining work |
|---|---|---|---|---|
| R111 | P0 | Give the library build a distinct version and a tested migration from the prior release. | Implemented | The migration guide requires a fresh full installation and preservation of the old folder. |
| R112 | P0 | Make install and rollback resumable through a persistent record of completed file moves. | Implemented | recovery records each rename and replays interrupted install and rollback on startup. |
| R113 | P0 | Require the library module, generator, catalog, images and meshes in release validation. | Implemented | build.py and library-src/validate.py validate required library sources and outputs. |
| R114 | P1 | Give each background job its own input snapshot and task identifier. | Implemented | Tasks have IDs and shot identity checks. Checks stage a working copy and use locked source files. |
| R115 | P1 | Centralize rules for saving, changing scenes, previews and checking. | Implemented | flow.can_change and before_switch share the preview, progress, save and navigation gates across Studio operators. |
| R116 | P1 | Treat abandoned checks as interrupted and offer a restart from the latest safe save. | Implemented | Abandoned runs clear the running flag and Choose offers restart from the last save. |
| R117 | P1 | Cache catalog metadata and thumbnails outside the Blender draw callback. | Implemented | The library metadata and icons load during catalog refresh. |
| R118 | P1 | Show a time estimate only after enough local rendering samples exist. | Implemented | An ETA appears after five render samples and only during rendering. |
| R119 | P1 | Bound diagnostic history by size and age while protecting current results and saved versions. | Implemented | Diagnostic pruning protects the active result, snapshots and archives. |
| R120 | P1 | Show a help ZIP contents preview and scrub paths from archive names as well as file contents. | Implemented | Help lists included records. The archive scrubs identifying paths and uses generic log names. |

## Teach and test the workflow

tests/use.py, tests/screens.py, tests/test_shots.py, guide-src/make_guide.py

| ID | Priority | Recommendation | Status | Implementation or remaining work |
|---|---|---|---|---|
| R121 | P1 | Make Skip practice resolve a pending preview before marking the guide complete. | Implemented | The practice exit discards a pending preview before leaving. |
| R122 | P1 | Give practice a distinct completion message and route to the first real shot. | Implemented | Practice completion offers a direct route to Choose. |
| R123 | P1 | Reserve red for errors and use the normal primary color for coaching. | Implemented | Coaching uses blue, with red reserved for problems. |
| R124 | P1 | Run first-start tests from empty settings in both languages and regenerate outdated guide screenshots. | Implemented | Both first-start walkthroughs begin without studio.json. Screenshots were regenerated in both languages. |
| R125 | P0 | Run UI automation on a temporary installation with generated jobs and its own finished folder. | Implemented | The GUI harness copies the app to a temporary folder and generates its own test jobs. |
| R126 | P1 | Test compact and high-scale layouts using long labels from both languages. | Implemented | Compact and 150% screen runs include long English and Chinese labels. |
| R127 | P1 | Measure cancellation from the request separately from shot setup. | Implemented | Cancellation tests report first progress, request time, stop time and observed surviving children separately. |
| R128 | P1 | Run a parity set of ten real packages with at least five known failures. | Field | The parity comparison script is ready. Ten paired real results including five failures are unavailable. |
| R129 | P1 | Test the portable release on a clean offline standard-user PC. | Field | The local isolated Windows runs cannot establish a clean standard-user machine or network behavior. |
| R130 | P1 | Watch three beginners repair a returned shot without coaching. | Field | Three independent beginners and uncoached observations are still needed. |

## Explore faster corrections

desk.py, coordinator.py, quick.py, tests/benchmark.py, tests/pilots.py

| ID | Priority | Recommendation | Status | Implementation or remaining work |
|---|---|---|---|---|
| R131 | P2 | Measure repair effort locally by issue category with consent. | Implemented | Help offers session consent. The summary estimates active interaction time and repeats without job content. |
| R132 | P2 | Benchmark geometry checks against short and long production shots. | Field | Export and geometry timing exist. The local two-shot comparison cannot establish a production bottleneck. |
| R133 | P2 | Experiment with rechecking the edited interval for rapid feedback. | Pilot | Both interval probes missed full-shot findings. The experimental option stays out of the repair workflow. |
| R134 | P2 | Add a local before-and-after review sheet for returned shots. | Implemented | The local HTML sheet shows one before/current pair, the last automatic repair and visual notes. |
| R135 | P2 | Offer reusable, actor-relative adjustments for repeated problems in one shot. | Implemented | Contact can reapply a rig-relative vertical offset in another interval through a new preview. |
| R136 | P3 | Test optical tracking from a point the tasker places on the reference. | Pilot | The offline patch tracker stops on cuts and weak matches. Only synthetic sequences have been tested. |
| R137 | P3 | Evaluate an optional offline silhouette comparison on approved sample footage. | Field | The mask comparison groups false alarms. Approved footage and independently labeled masks are still required. |
| R138 | P3 | Try camera-motion estimation using manually selected stationary landmarks. | Pilot | The image-space pan and zoom fit rejects contradictory landmarks. Real line-tool comparison is still pending. |
| R139 | P3 | Pilot a coordinator queue for running final checks on saved work after editing. | Pilot | A single-worker saved-shot queue checks revision and input hashes. Coordinator field use remains untested. |
| R140 | P3 | Test whether suggestions based on past accepted fixes reduce correction time. | Field | The paired evaluation tool checks overlap and rework. No held-out user results or learned suggestions are enabled. |

## Release verification

The Windows portable ZIP is 493,752,498 bytes. Its SHA-256 is `b97ad648b6dcbfdf6b3129c6f7fdf7d301457c8bb4a8d53c2b177b24c2b5819d`.

- The full suite passed 84 tests during implementation, including 13 full-check scenarios. Following the final editor changes and the addition of a snapshot regression, all 72 tests in the default suite passed. These runs overlap.
- The first-start tests began with empty settings in both languages. The full English and Chinese practice runs scored 5.0 with an alignment warning. A final English interaction run passed through visual review. Both languages exercised precision controls, foot measurement, silhouettes, the wipe and preview exit.
- One synthetic queued repair ran through the real packer and checker and produced a verified repair ZIP and CSV entry. A separate test refused a changed same-size, same-timestamp queue input.
- The cancellation regression observed the first render progress at 41.1 seconds. Shutdown took 0.7 seconds after the request. No observed child process survived that run.
- Five synthetic pilot tests passed. They establish behavior of the analysis scripts only. The [field checks](field-checks.md) remain open.
- All 26 models passed validation. ZIP integrity, source and guide comparison, extraction and the bundled self-test including rendering passed. A disposable 0.6.0 sample with prior state retained working scene bytes, labels and notes while losing old approval. No signed incremental update was generated.
