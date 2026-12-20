# Desktop and Studio engineering audit

Baseline `52096d8` · Desktop 1.1.7 · Studio 0.8.4 · Windows x64

## 1. Findings and priorities

The highest risks were work completing after sign-out, transport failures appearing successful, and transfers
getting stuck on invalid acknowledgements. Regression tests came first for those paths. Next came repeated
date parsing and filesystem calls, duplicated chat and ZIP logic, and gaps in JavaScript checking and Python
linting. Existing IPC names, website contracts, database schemas, storage locations and UI styling were retained.

## 2. Architecture

React features use a typed bridge to the preload allowlist. Main-process handlers own privileged operations.
The API client manages authentication and delegates response handling to a separate module. Session changes
invalidate pending work in both processes. Studio remains a separate Blender application that shares jobs
and results through files. This keeps the existing deployment model and limits changes to module boundaries.

## 3. Source layout

Selected paths, excluding generated outputs, local inputs and caches.

```text
.
├── build/                          Installer assets and configuration
├── docs/                           Design reviews, trial records and support notes
├── scripts/                        Builds, release checks, smoke tests and benchmarks
├── src/
│   ├── main/
│   │   ├── app/  handlers/         Lifecycle, policy and IPC entry points
│   │   ├── net/  transfers/        API, responses, sockets and resumable files
│   │   ├── chat/  team/  work/     Domain services and local caches
│   │   └── studio/  updates/  shared/
│   ├── preload.js
│   └── renderer/src/
│       ├── app/                    Startup, navigation and page hosting
│       ├── features/               Chat, calls, session, tasks, team and other screens
│       └── shared/                 Bridge, UI, language resources and utilities
├── studio/
│   ├── addon/model3d_studio/       Blender integration, jobs and job_archive.py
│   ├── shared/                     Pack validation
│   ├── tests/                      Standard and real-shot suites
│   └── build.py                    Portable build from pinned inputs
└── test/                           Desktop unit and integration suites
```

## 4. Major refactors

- Moved status, redirect, body and stream handling to [response.js](../src/main/net/response.js).
  Existing API exports remain available. A late 401 can reuse a token refreshed by another request.
- Extracted [directory loading](../src/renderer/src/features/chat/people.ts) and
  [message submission](../src/renderer/src/features/chat/submitMessage.ts). Concurrent lookups share one
  request. Delivery retains message identifiers, progress callbacks and the existing IPC paths.
- Moved call cleanup into the session feature to remove its reverse import of the application root.
  Broke the eager Studio editor/UI import cycle while keeping registration entry points.
- Separated [archive planning](../studio/addon/model3d_studio/job_archive.py) from job state and extraction.
  Normal imports and preserved revisions share extraction logic. Status reads reuse a single state snapshot.

## 5. Cleanup and dependencies

Removed unused imports, a redundant directory helper, duplicate send and extraction logic, repeated metadata
reads and two nested copies of `semver@7.7.4`. A targeted override reuses 7.8.6 and leaves older major lines
alone. Declared the already-used `js-yaml` and `@types/node` as direct development dependencies. No direct
package or asset was proven safe to drop. Much of the Python diff is Ruff formatting across Studio and its
tests. The build now applies the locale transform only to the translation loader.

## 6. Measured performance

Local Node 24.15.0 measurements. Each timing is the median of nine batches using the same synthetic data.
Run `npm.cmd run benchmark` from the root to repeat the workloads. Times vary with machine load.

| Work per batch | Before | After |
| --- | ---: | ---: |
| Sort 200 conversations with ISO timestamps and two pins, 250 times | 104.77 ms | 11.30 ms |
| List 200 pending ZIP files, 10 times | 142.74 ms | 39.42 ms |
| ZIP metadata calls per listing, counted separately | 600 | 200 |

Sorting computes each date and pin rank once. Studio reuses one stat per file. A later timing run measured
13.29 ms and 55.14 ms respectively. These results measure local operations only. Reduced request duplication
and earlier stream cancellation should save work, but live latency, memory use and startup gains were not measured.

## 7. Security and reliability

- Kept cancellation active through multipart preparation and response consumption. Broken success responses
  surface errors. Chat images enforce the 8 MiB limit while streaming even without a length header.
- Bound stalled upload replies and reject invalid offsets. A conflict can still rewind by many chunks.
  Added regression coverage for both legitimate recovery and alternating conflict loops.
- Discard stale socket, badge, picker, chat and team results across accounts. Screenshot previews expire
  and are single-use. Error reports scrub quoted secrets and error locations.
- Made pending ZIP scans tolerate disappearing files and invalid dates. Malformed check records cannot
  mark a shot ready. Added [environment examples](../.env.example) and ignored local environment files.

## 8. Verification

| Check | Baseline | Final result |
| --- | --- | --- |
| Desktop tests | 189 passed | 211 passed, none skipped |
| Standard Studio tests | 250 passed on source | 252 passed on the rebuilt add-on |
| Blender and FFmpeg shot tests | Separate slow suite | 13 passed with `python studio/tests/run.py --source test_shots` |
| Type checking and production renderer | Passed under prior settings | Passed with JS checking and unused locals enabled for main, preload and scripts |
| Python lint and format | 70 lint findings, 136 files flagged by default format check | Ruff 0.15.1 passed, 137 files formatted under the repository configuration |
| Electron source smoke | Passed | English and Chinese passed with 708 translations each, disposable profiles |
| Build and package | Renderer built | Portable Studio and unsigned Windows x64 NSIS built in local output, key ASAR and Studio files verified |
| Dependency checks | 14 full-tree npm audit findings | Zero findings in both `npm audit` and `npm audit --omit=dev`. Clean offline install with scripts disabled and `npm ls --all` passed |

`npm.cmd run check` covers desktop type checks, renderer build, desktop tests and Ruff. Studio and Electron
smoke tests run separately. A static scan of 147 source JS/TS modules found no unresolved local runtime
imports or static cycles. It cannot establish every dynamic path. See the [development commands](../README.md#develop).

## 9. Remaining risks

After the initial cleanup, 12 findings remained in the packaging tree. Version-specific npm overrides
now select patched `tar`, `glob` and `minimatch` releases. The accompanying ASAR, Universal and
`node-gyp` updates account for changes to glob matching and tar streams. Electron Builder stays on
26.18.0. The runtime dependency versions are unchanged.

The overrides cross major versions and need review when Electron Builder updates. The installer uses
NSIS. The optional Squirrel toolchain still pulls in deprecated `rimraf` through `temp`. Its synchronous
cleanup passed a local check. npm also warns about deprecated `boolean` and `lodash.isequal`.
Audit results only cover known advisories at the time of the check. Main-process JavaScript still uses
non-strict checking. Authenticated multi-user sessions, live calls, exhaustive visual behavior, signed
installation, in-place upgrades and macOS builds were outside the verified coverage. Nothing was published.

## 10. Recommended follow-up

1. Retire overrides as upstream packages adopt the fixes. Rerun both audits and validate signed install,
   upgrade and rollback on disposable Windows machines before release.
2. Exercise two staging accounts through sign-out during transfers, concurrent chat updates and call teardown.
   Include both supported languages and compare the affected screens.
3. Run the fast checks on each change and the pinned Blender suite on a Windows runner. Tighten JavaScript
   types incrementally at IPC and service boundaries.
