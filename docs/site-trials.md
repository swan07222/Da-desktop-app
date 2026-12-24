# Multi-user checks for Desktop 1.1.7 and Studio 0.8.4

Run from the desktop repository in PowerShell 7. Use the adjacent website checkout with its dependencies and frontend already built. These tests use Node 26, PostgreSQL 16, FFmpeg, 7-Zip and Edge or the matching Playwright browser. If Node 26 is not on PATH, add `-Node "C:\path\to\node.exe"` to each command.

```powershell
pwsh -NoProfile -File scripts/trials/site-trial.ps1 -Suite load -Users 20 -Rounds 5
pwsh -NoProfile -File scripts/trials/site-trial.ps1 -Suite load -Users 120 -Rounds 5 -Seconds 60
pwsh -NoProfile -File scripts/trials/site-trial.ps1 -Suite load -Users 120 -Rounds 5 -ProfileDatabase
pwsh -NoProfile -File scripts/trials/site-trial.ps1 -Suite load -Users 300 -Rounds 5 -Seconds 90 -LargeUploads
pwsh -NoProfile -File scripts/trials/site-trial.ps1 -Suite load -Users 500 -Rounds 5 -Seconds 120 -LargeUploads
pwsh -NoProfile -File scripts/trials/site-trial.ps1 -Suite load -Users 1000 -Rounds 2 -Seconds 30 -LargeUploads -PoolMax 10 -DesktopPages
pwsh -NoProfile -File scripts/trials/site-trial.ps1 -Suite sessions
pwsh -NoProfile -File scripts/trials/site-trial.ps1 -Suite performance
pwsh -NoProfile -File scripts/trials/site-trial.ps1 -Suite release
pwsh -NoProfile -File scripts/trials/site-trial.ps1 -Suite browser
pwsh -NoProfile -File scripts/trials/site-trial.ps1 -Suite smoke
pwsh -NoProfile -File scripts/trials/site-trial.ps1 -Suite routes
pwsh -NoProfile -File scripts/trials/site-trial.ps1 -Suite benchmark
```

Each run starts a separate PostgreSQL cluster bound to loopback, creates disposable data and stops its server. The harness takes no site address or production login. Run timed comparisons one at a time. Reports go under `dist/site-trials`. Keep Playwright traces local because they can contain session data. Inspect skipped tests as well as failures. The archives suite reruns ZIP and team review coverage when 7-Zip was previously missing.

## What the measurements mean

The load test supports 8 to 1,000 generated accounts, 1 to 10 rounds and up to 300 seconds of paced work. It uses the desktop network client with independent in-memory session stores. Sign-ins are staggered in groups of six. Each account opens one authenticated live connection. A burst issues one action per eligible user simultaneously. A multi-request action includes all of its requests. The separate sustained phase spaces activity over the requested period and samples server memory and database connections once per second.

Use `-PoolMax` to compare connection limits on the disposable backend. The default is 10 and the allowed range is 1–50. The report records the limit observed in the site's metrics. The test also compares the complete active work list with its individual pages, including ordering, ownership and pay visibility. Repeat a workload with the same options and no competing suites before drawing conclusions about pool size.

Use `-DesktopPages` for the new active-list requests. Omit it for the legacy full-list burst. Both modes check that the first desktop page contains all of the worker's own shots, that the search index includes off-page shots without private fields, and that loading all pages returns the same shots as the full list. This exercises the network client and backend. It does not measure Electron rendering or the time to download every page.

Workers compete for a single shot, release it, take individual shots, and exchange messages with their own team leads. The test checks saved ownership, per-viewer claim labels and pay visibility, participant identities, mention recipients, role restrictions, team visibility, review records and file hashes. The default upload scenario sends two pieces of approximately 64 KiB and reopens the upload between pieces. It verifies the staged bytes before submission. The separate smoke suite covers the submit, review, repair, client delivery and sign-off steps with the website's own fixtures.

The machine runs both the server and test clients. These measurements exclude internet latency, production storage and concurrent workstation rendering. The browser suite runs separately, with one browser worker. Use the 95th percentile to compare runs of the same scenario. Individual step percentiles cannot be added to produce a workflow percentile.


## Slow transfers and profiling

With `-LargeUploads`, four workers each stream a 32 MiB synthetic file in four 8 MiB requests. Each stream sends 256 KiB every 60 ms and pauses 1.5 seconds before reopening after the first request. The server must return the same upload ID and exact offset. The trial compares all staged files against their original SHA-256 hashes. These are controlled delays on loopback. The test does not simulate packet loss or internet routing. The four large transfers contribute to the maximum but usually fall above the 95th percentile.

The report includes separate refresh and identity timings. During page, upload and refresh bursts the driver samples the site's metrics with a 100 ms pause between responses. The paced period uses a one-second pause. A sampled peak can miss brief spikes. The reported desktop request count excludes metric reads.

Use `-ProfileDatabase` for diagnosis. It loads `scripts/trials/site-profile.js` only in the local website child and writes `profile.json` with counts, total elapsed time and 95th percentiles for PostgreSQL pool acquisition and query execution. The profiler groups calls by request context, operation and table. It records no SQL text, parameters, account IDs or tokens. Shared work counts against the request that started it. Background callbacks can inherit that request's category. Concurrent durations overlap and profiling adds overhead, so compare counts across equivalent workloads. The `sessions` suite covers upload storage, identity lookups and live notifications.

## Local release rehearsal

The release suite requires both `dist` and `dist/candidate` to contain the installer, matching detached signature, block map and manifest. It starts the website in production mode with a private database, disposable configuration and a loopback-only listener. It checks the delivery of the real signed installer, HTTP range requests, rollout eligibility at 10% and 100%, withdrawal and a signed download of the prior release. It leaves the live feed unchanged. External TLS, proxy routing and remote deployment are outside this check.
