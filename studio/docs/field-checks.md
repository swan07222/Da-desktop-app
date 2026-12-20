# Field checks for Studio 0.8.4

## Local candidate checks

The 0.8.4 candidate was tested on Windows with Blender 5.3.0 and checker 0.9.7. Keep the following checks together when validating a new build.

- Run `python studio/tests/run.py --source` and `python studio/tests/run.py --source test_shots`. The latter exercises the real packer, renderer and checker with both passing and intentionally invalid scenes.
- Run `python studio/tests/use.py studio/spike-out/controls --tools` for the editing walkthrough. Compare the corrected practice shot by eye even if the score is 5.0. An alignment warning still requires review.
- Run `python studio/tests/use.py studio/spike-out/packaged --built --build-dir studio/dist/0.8.4/Ybtianke-Offline-Studio --stop work --lang zh` for the packaged copy. Repeat with `--lang en` for English. Use a new output directory for each run.
- Recheck an edited shot, cancel a multi-person correction and verify both poses. Verify that switching revisions preserves the prior folder. Check a nearly full removable drive with an existing valid ZIP, then replace the local ZIP during another handoff. Only the exact delivered copy should be marked.
- Run the bundled Blender with `-b --factory-startup --offline-mode --disable-autoexec --python-exit-code 1 --python studio/tests/motion_stress.py` from the repository root. This synthetic 480-frame scene checks cancellation, contact and body probes with three actors. Record elapsed time separately from real shot timings.
- After packaging, run `python studio/tests/verify_candidate.py studio/dist/0.8.4/Ybtianke-Offline-Studio-0.8.4.zip` to compare the portable archive against the desktop payload and source modules. Then run `node scripts/check-upgrade.js` to check the update from the previous desktop installer.

The desktop installer uses an internal bundle revision for repeat builds of 0.8.4. Reinstall over an earlier 0.8.4 candidate and check that the bundled files refresh once and existing jobs remain in place. Check that a later Studio version stays installed.

The automated handoff uses a temporary directory. Physical media, individually supplied server comparisons, standard-user deployment and participant studies remain separate field checks.

The [implementation register](recommendations.md) distinguishes software changes, pilots and field evidence. Use approved local copies. Keep identifying material, user files and pilot data out of the repository. No command below submits a package.

## Real package parity · R128

Run Studio's full check and pair the result with the coordinator's independently supplied server report for exactly that saved version. Record at least ten different real packages, including five known failures. Use an anonymized package key, the QC version from each report, passed or problems for each outcome and space-separated failure IDs. Omit warnings from the ID fields. The header is

    package,local_status,local_qc,local_ids,server_status,server_qc,server_ids

Run `python tests/pilots.py parity results.csv`. An insufficient sample or any entry under investigate requires follow-up. Check version, actor links, package digest and the differing raw findings. Record a reason and a retest for each mismatch. Synthetic fixtures cannot establish server agreement.

## Standard-user machine · R129

On a clean Windows machine with a standard account and no network connection, take a baseline of personal Blender preferences and enable the organization's approved connection-attempt logging. Extract the full release to a user-writable path containing both spaces and Chinese text. Record OS build, display scale, available disk space and the release digest. Use the following checklist.

- Run `studio.bat selftest`, then start Studio. Verify that the guided practice opens, the offline guide loads and no administrator privileges are requested.
- Complete one practice repair. Verify that the client finished folder stays empty.
- Work on a disposable returned shot. Check the source hashes, cancel a render, restart, finish, copy the archive and verify the handoff CSV.
- Repeat after copying a prior installation's jobs into a fresh 0.8.4 folder. Check that saved scenes and reviewer notes survive. Confirm that the previous installation remains usable.
- Compare personal Blender settings before and after. Record unexpected file writes, connection attempts and any elevation prompt. A disconnected machine alone cannot prove that no connection was attempted.

## Beginner repair study · R130

With consent, give three first-time taskers equivalent returned shots and the reviewer notes. Let each work unaided from startup to locating the correct ZIP. Do not submit the files. Use anonymous IDs and the same completion rubric. Record any prompt or intervention and repeat the task with equivalent unseen shots after changes.

    participant,build,shot,first_correct_edit_s,incorrect_edits,help_requests,verified_zip,total_s,observations

Count a correct edit only after checking the intended actor, frame and change. Verify the package ID and local digest independently. Record failure to complete instead of omitting an observation.

## Measurement and experiments · R131–R140

Studio's optional timing summary estimates active time between consecutive interactions and counts repeated acceptances for the same current issue. Time spent reading without interacting is not measured. Trial timing is separate from this estimate.

- Run `python tests/benchmark.py --range 29 42 short.blend long.blend` after building. Choose a valid interval for both inputs. Use disposable saved copies. Repeat on short and long production shots under the same load before selecting an optimization. The result separates export and geometry seconds. The partial flag marks experimental results.
- The initial interval comparison used the practice shot and one local saved scene. Full checks produced contact and floating on the first and foot_slide on the second. The same interval returned bones_unprobed for both. This experiment failed the equivalence test. Never use interval results for delivery.
- Use `studio.bat review-sheet PACKAGE` to inspect the latest recorded automatic change beside the saved scene. This is a one-frame check. Confirm motion separately. Reuse under Contact repeats a vertical offset on another selected interval.
- The optional NumPy experiments use `python tests/pilots.py MODE input.npz`. The arrays stay local. Use `track` with grayscale frames shaped N × H × W, xy in pixels and optional zero-based cuts. Inspect the JSON proposal before use. No keyframes are created. Use `masks` with paired binary reference and model masks and an array of group labels. Only use known matching poses to measure false alarms for clear, occluded and loose clothing samples. Use `pan` with first and last arrays of corresponding stationary landmark pixels. Compare held-out reprojection error against the line tool on real pans and zooms.
- Queue one saved shot and modify it after queueing. Verify a stale refusal. Retry with a fresh revision, one busy shot and one known failure. Confirm that only verified output reaches the handoff list.
- For R140, record accepted examples under the training arm. Use different shots for a paired baseline and suggested trial. Counterbalance order and score blind. The CSV header is `shot,arm,seconds,undos,quality`. Run `python tests/pilots.py effort trials.csv`. Ratings are 0–5. Additional undo events or a lower median visual rating trigger the stop flag. A faster median alone is insufficient grounds for enabling suggestions.

Run `python -B tests/test_pilots.py` with a development Python containing NumPy to verify the synthetic cases. The development experiments are excluded from the portable app.
