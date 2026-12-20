# Multi-user trial · December 19, 2026

The original 120-account runs identified a delay in opening and resuming uploads. The follow-up used the same desktop client against a local website with the backend fixes. No production service was changed.

## Follow-up results

All three workloads finished with zero unexpected errors. Each account opened its own live connection, refreshed its session, checked its identity and signed out. Each shared-shot race had exactly one winner. No test account sessions remained in the database in the 120- and 500-account runs, which included that additional assertion.

| Measurement | 120 accounts | 300 accounts | 500 accounts |
|---|---:|---:|---:|
| Desktop HTTP requests | 6,619 | 20,327 | 42,023 |
| Verified resumed uploads | 96 | 240 | 400 |
| Messages verified | 420 | 1,050 | 1,750 |
| Review decisions verified | 12 | 30 | 50 |
| Seconds of paced work | 60 | 90 | 120 |
| Mixed pages p95 (ms) | 278 | 1,474 | 2,279 |
| Upload and resume p95 (ms) | 449 | 2,148 | 2,045 |
| Refresh and identity p95 (ms) | 141 | 359 | 513 |
| Paced responses p95 (ms) | 10 | 414 | 40 |
| Peak sampled pool queue during uploads | 47 | 202 | 251 |

The 120-account run (`78b29ecf`) ran separately after the final fixes. It also checked the live workbench response for all 96 workers, including upload ownership and the privacy of other people's result messages. The 300- and 500-account runs (`4f2e5084` and `588dfaa5`) overlapped other tests and preceded the final notification module split and fallback for workbenches without upload storage. Each included four throttled 32 MiB files. The rest were about 128 KiB. The slowest upload in the 500-account run took 10.61 seconds. All 400 workers received live upload updates, with at most seven per worker.

The machine hosted both the site and simulated clients. Results vary with competing work. The last 500-account run sampled zero pending database requests during paced work, but up to 446 during simultaneous page requests and 222 during simultaneous refresh. Peak sampled site memory during the page burst was 850 MiB. The next capacity check should use a staging host with production-like storage, network latency and concurrent quality checks. These local tests do not establish production capacity.

### Regression checks

- All 14 Edge browser tests and 72 smoke checks passed. The smoke cases included final submission, repair and client sign-off.
- The broad backend suite recorded 862 passes, four failures and one Linux-only skip on Windows. The failures covered startup file size and three live workbench routes with no configured upload directory. After fixes, the focused rerun passed all 42 checks, including those four cases. The entire backend suite was not repeated after that rerun.
- Website type checks and lint of the 14 touched backend files passed.

## What changed

- The result and dispatch upload stores check quotas before creating a directory. Readers waiting for the same directory share a scan. A request arriving after a scan starts waits for a fresh scan so another process's writes remain visible. Two simultaneous opens of the same file in one process now reuse one session.
- Disk space is checked and reserved together within the server process. A failed first write releases its reservation and removes partial metadata. A regression test confirms that only one of two 40 MiB uploads starts when 60 MiB is available.
- Result upload updates are grouped by work group over 300 ms. Recipients are checked at delivery and split into batches to fit the database notification limit. Large bursts can request a full list refresh.
- Simultaneous identity checks share a fresh database query. Token rotation, expiry, revocation and the ten-connection pool limit remain in place. Workbench page loads in the same group share reads in batches of up to 32. Each viewer's claims, sample visibility and pay are evaluated separately.

## Measurements during the fixes

| Local test | Before | After |
|---|---:|---:|
| 120 accounts, 96 uploads, upload workflow p95 | 3,725 ms | 701 ms |
| Same runs, initial upload open p95 | 2,933 ms | 398 ms |
| Same runs, reopen p95 | 2,157 ms | 149 ms |
| Same runs, refresh and identity p95 | 162 ms | 150 ms |
| 500 accounts, 400 uploads including four paced files, upload workflow p95 | 24,410 ms | 1,921 ms |
| Same 500-account runs, peak sampled pool queue during uploads | 1,171 | 366 |
| Two profiled 120-account bursts, workbench pool requests | 2,010 | 113 |

The 120-account comparison used runs `f496d62e` and `5acf19fa` around the initial scan and identity fixes. The 500-account comparison used `e318fd18` and `c2fe43b6` around the notification and first workbench changes. The profile comparison used `c2d16876` and `594e6da6`, with 360 workbench page requests each. The profiled runs overlapped other tests. Profiling counts pool requests in the workbench request context, including shared reads attributed to their initiating request.

The original one-second refresh delay varied considerably between runs. The fresh baseline already reached 162 ms before any fixes. Under a simultaneous 500-user refresh burst the two runs took 905 ms and 1,111 ms at p95. The results do not establish a consistent refresh speedup. The queue measurements are samples and count pending database work, which can exceed the number of users.

## Original 120-account trials

### Test setup

The Windows test host ran Node 26.15.1, PostgreSQL 16, the local website checkout and Desktop 1.1.7's network client. The test used the working copies, including uncommitted changes. Studio remained at 0.8.4. Each run had its own disposable database and 2,109 synthetic shots. The 120 independent accounts comprised 96 workers in 12 teams, 12 reviewers and 12 dispatchers. Each opened an authenticated WebSocket. Sign-in took place in batches of six.

Both trials included synchronized actions followed by 60 seconds of paced work. Each user waited approximately 1.2–2.8 seconds between actions in the paced period. The first run overlapped other local tests. The second ran separately. Both had zero unexpected failures and 120 live connections at the end of the activity period.

| Measurement | Run 1 | Run 2 |
|---|---:|---:|
| Total desktop HTTP requests | 6,520 | 6,400 |
| Requests in the paced minute | 3,579 | 3,459 |
| Paced response time, median | 5 ms | 16 ms |
| Paced response time, 95th percentile | 16 ms | 323 ms |
| Slowest paced response | 188 ms | 1,693 ms |
| Peak sampled server memory | 395 MiB | 370 MiB |
| Peak sampled database connections | 10 | 10 |
| Peak sampled requests waiting for a database connection | 0 | 10 |

### Simultaneous activity

| Action, 95th percentile | Run 1 | Run 2 |
|---|---:|---:|
| Claim the same shot | 244 ms | 195 ms |
| Claim individual shots | 230 ms | 168 ms |
| Load role-specific pages | 561 ms | 460 ms |
| Download and compare a small pack | 228 ms | 180 ms |
| Send a message | 175 ms | 134 ms |
| Open review and approve | 97 ms | 90 ms |
| Open, send, resume, finish sending and verify bytes | 5,552 ms | 5,570 ms |
| Refresh session and check identity | 1,439 ms | 1,121 ms |

Each run confirmed one winner when 96 workers competed for one shot. It also verified 96 individual owners in PostgreSQL, 96 downloads, 96 resumed uploads, 420 chat messages in 84 conversations, mention recipients, 12 approval events, role restrictions and team visibility. Accounts refreshed their sessions and signed out. The load test used small synthetic files of about 128 KiB. It checked the stored bytes before submission. The separate smoke suite exercised final submission and delivery.

In the smaller comparison run with 20 users and 16 simultaneous uploads, the same upload workflow took 885 ms at the 95th percentile. With 96 simultaneous uploads it took about 6.3 times as long. These are short samples on a shared Windows host.

### Original supporting checks

- The website's separate eight-client, single-account benchmark completed 1,327 requests in ten seconds with zero errors. The 95th percentile was 172 ms for dispatch, 208 ms for project detail and 116 ms for earnings. A single scan of 500 upload sessions took 24 ms cold and 8 ms cached.
- The website backend run passed 849 tests. Three were skipped. The two ZIP and team-review cases passed in a separate 21-test run with 7-Zip available. The Linux-only process-group case could not run on Windows.
- All 13 Edge tests passed, including the role-specific pages, narrow chat layout, mobile navigation in English and Chinese, accessibility checks, saved preferences and report permissions.
- All 72 website smoke checks passed, covering account onboarding, project upload, assignment, review, repairs, redelivery and client approval.
- The initial trial incorrectly expected regular workers to open the team-lead briefs page. The final tests require the expected HTTP 403 for those accounts and check the authorized page as a lead.

See [how to run the tests](site-trials.md) for the test commands, prerequisites and data isolation.
