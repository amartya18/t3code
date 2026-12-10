import type { HistoryWorld, WorldChild, WorldHomeMessage } from "./world.ts";

const KESTREL_EXPORT_REPLY = [
  "Kestrel CSV export audit is finished. Measured column parsing across 24 billing schemas and trimmed worker heap overhead by 38 percent. Export workers now flush every 500 rows to disk and write UTF-8 headers cleanly. Full breakdown and production limits follow below.",
  "",
  "First, memory profiling on the streaming writer showed that per-row string allocation was responsible for nearly half of peak RSS during wide ledger exports. Switching the serializer to reuse a preallocated row buffer cut garbage collection pauses from 90 ms down to 14 ms on average across all sampled customer accounts.",
  "",
  "Second, header escaping was inconsistent between European decimal locales and North American tax schedules. Both code paths now share a single RFC 4180 quoting helper, so embedded commas, line breaks, and currency symbols round-trip cleanly when opened in Excel or Google Sheets without shifting columns.",
  "",
  "Third, compression overhead was checked on multi-megabyte exports. Running gzip at level 4 instead of level 9 shaved 41 percent off wall-clock export time while adding less than 3 percent to output file size. Downstream S3 uploads completed with zero socket resets once keep-alive pooling was enabled on the worker container.",
  "",
  "Fourth, database cursor behavior under concurrent writes was verified with snapshot isolation enabled. Long-running queries previously held read locks against the invoice line-item index for over two minutes during month-end close. Moving the export reader to the analytics replica eliminated lock contention on the primary database while keeping replication lag under 400 milliseconds.",
  "",
  "Fifth, temporary scratch files in the worker pod are now cleaned up inside a finally block on client disconnect, which closes the disk-leak issue reported two weeks ago when browsers cancelled large downloads midway through streaming.",
  "",
  "Sixth, production sizing and safety limits were measured against the 2 GB worker container ceiling. For production safety, cap single-job CSV exports at 42,000 rows per file; anything larger should split across background chunks and deliver a zipped bundle link once every shard finishes.",
  "",
  "Next step is wiring the chunked bundle option into the dashboard button next week; the single-file streaming patch is merged and live on staging.",
].join("\n");

const MINT_ARCHIVE_REPLY = [
  "Mint POS receipt archive audit wrapped up across 34 cafe registers. Local scratch buffers now flush every 250 receipts to SQLite WAL segments before checksum verification so sudden power loss never leaves half-written JSON lines. Full storage profile and nightly upload limits follow below.",
  "",
  "First, disk fragmentation on older Android register tablets was slowing down end-of-day archive compaction. Switching from per-order files to hourly SQLite WAL buckets cut flash write amplification by 57 percent and dropped tablet storage warnings at high-volume downtown branches.",
  "",
  "Second, tax line-item snapshots were missing discount codes on split-tender orders when a cafe ran offline for more than forty minutes. The archive serializer now captures the resolved tender breakdown directly from the local receipt ledger before queuing it for upload.",
  "",
  "Third, TLS handshake reuse between store routers and the regional ingest endpoint was verified over metered LTE failovers. Persistent HTTP/2 sessions cut connection setup overhead by 62 percent during the 01:00 local upload window when all registers wake up together.",
  "",
  "Fourth, duplicate receipt ingestion on retries was checked against two weeks of Marina and Civic Center branch captures. Adding a composite store-id and monotonic sequence constraint on the archive ingest table rejected every synthetic replay cleanly with zero lock contention.",
  "",
  "Fifth, gzip level 3 compression on the JSONL payload hit the best balance between low-end tablet CPU ceilings and cellular bandwidth caps, shrinking average nightly uploads from 18 MB to 3.4 MB per store.",
  "",
  "Sixth, nightly upload batching was measured against store LTE timeouts and ingest worker memory ceilings. For reliable overnight transfers, cap nightly archive uploads at 1,500 receipts per batch; busy venues with higher daily volume should split across sequential batches with a short jitter pause between uploads.",
  "",
  "The WAL compaction patch is merged to main and ready for the next register image rollout.",
].join("\n");

const HARBOR_UPLOAD_REPLY = [
  "Harbor image upload audit is complete after profiling mobile client retries and CDN origin transfers across four regions. Streaming decoders now read in 256 KB chunks into bounded ring buffers to stop sudden heap spikes on slow cellular links. Full pipeline notes and request limits follow below.",
  "",
  "First, EXIF orientation and GPS metadata stripping previously loaded the entire decoded bitmap into worker memory before re-encoding thumbnails. Switching to libvips sequential pipeline mode dropped peak worker RSS from 640 MB to 115 MB during concurrent merchant catalog imports.",
  "",
  "Second, content-type sniffing rejected valid HEIC photos coming from newer iOS builds whenever the client omitted an explicit filename extension. Updating the magic-byte detector fixed every captured merchant upload without relaxing the allowed mime-type list.",
  "",
  "Third, origin timeouts during regional S3 multipart commits were traced to overly tight 15-second idle read deadlines on the internal proxy. Raising the proxy upstream read timeout to 45 seconds cleared every transient 504 seen in the October ingest logs.",
  "",
  "Fourth, malware and malformed-header scanning was moved ahead of thumbnail generation in the worker queue so corrupt uploads fail fast in under 80 milliseconds instead of tying up CPU threads on broken frames.",
  "",
  "Fifth, signed CDN cache headers now include the normalized format and width parameters so WebP and JPEG formats never collide at edge nodes after a merchant replaces a product photo.",
  "",
  "Sixth, gateway payload sizing was profiled against mobile timeout curves, proxy buffers, and worker concurrency limits. For predictable latency and worker stability, set the max payload size for Harbor image uploads at 12 MB per request; anything larger should go through the presigned direct-to-S3 multipart flow instead of the API gateway.",
  "",
  "Proxy timeout changes and the libvips patch are live on staging; gateway limit enforcement is queued behind the mobile client update.",
].join("\n");

const SNIPPET_TRAP_MESSAGE =
  "Bento billing schema migration review wrapped up after checking all table locks, index builds, foreign key constraints, and replica lag across the primary cluster. Based on the dry run on production snapshots, the migration is safe to run only after the backfill, which hasn't started yet. Do not trigger the alter script until ops finishes the backfill rows and confirms zero null foreign keys. We also verified that adding the composite index on invoice_adjustments takes 19 seconds concurrently without blocking checkout writes, that the read replica stayed within 180 milliseconds of primary during the replay, and that rollback scripts restore the previous constraint names cleanly if the maintenance window runs short. Ops has the backfill script queued for Thursday's low-traffic slot and will ping once row counts match.";

interface Exchange {
  readonly atUser: string;
  readonly atHome: string;
  readonly user: string;
  readonly home: string;
}

const EXCHANGES: ReadonlyArray<Exchange> = [
  // 1 (pos 1, 2) - 2026-11-02
  {
    atUser: "2026-11-02T09:00:00.000Z",
    atHome: "2026-11-02T09:04:00.000Z",
    user: "Amar: Morning. Give me the Monday rundown across the active repos.",
    home: "Morning rundown: Harbor API handled 1.3 million daily requests over the weekend with p99 at 114 ms and zero pager alerts. Cedar Kiosk firmware 2.2 is soaking on four bench units ahead of lobby battery checks. Bento Billing closed October invoicing without manual retries, and Alder Fleet telemetry ingest is steady after last Friday's partition rollover.",
  },
  // 2 (pos 3, 4)
  {
    atUser: "2026-11-02T14:10:00.000Z",
    atHome: "2026-11-02T14:16:00.000Z",
    user: "Amar: Check if the Pine Auth staging cert auto-renewed last night.",
    home: "Checked Pine Auth staging: the ACME job renewed the wildcard cert at 03:14 UTC, reloaded Envoy cleanly, and now expires on January 31st. Zero dropped TLS handshakes during reload.",
  },
  // 3 (pos 5, 6) - 2026-11-03
  {
    atUser: "2026-11-03T10:20:00.000Z",
    atHome: "2026-11-03T10:26:00.000Z",
    user: "Amar: Any leftover CORS warnings in Harbor API gateway logs?",
    home: "Still seeing preflight 403s from two older merchant admin subdomains on Harbor API. Opened a small cleanup thread to tighten the allowed-origin matcher and drop the legacy regex rules.",
  },
  // 4 (pos 7, 8)
  {
    atUser: "2026-11-03T16:40:00.000Z",
    atHome: "2026-11-03T16:45:00.000Z",
    user: "Amar: Pull the latest Quartz Docs search zero-result queries from last week.",
    home: "Top zero-result searches on Quartz Docs last week were webhook signature rotation, VAT invoice credit notes, and offline terminal sync. About 11 percent of help searches came back empty, mostly because titles use internal service names instead of customer terms.",
  },
  // 5 (pos 9, 10) - 2026-11-04
  {
    atUser: "2026-11-04T09:30:00.000Z",
    atHome: "2026-11-04T09:36:00.000Z",
    user: "Amar: How is Kestrel nightly archive storage growing this quarter?",
    home: "Kestrel raw export buckets grew to 4.8 TB in S3 standard storage because nobody set an expiration rule on temporary staging exports. Planning a lifecycle cleanup pass next week once ops signs off on the cold-tier window.",
  },
  // 6 (pos 11, 12) - 2026-11-05
  {
    atUser: "2026-11-05T17:15:00.000Z",
    atHome: "2026-11-05T17:20:00.000Z",
    user: "Amar: Did the Harbor CORS cleanup finish?",
    home: "Yes, [Harbor API gateway CORS cleanup](t3://thread/env-1/home-launched:harbor-cors-headers) merged PR 36 and deployed to staging. Preflight 403s dropped to zero in the replay logs and the old regex allowlist is gone.",
  },
  // 7 (pos 13, 14) - 2026-11-06  [FAR: older-settled-far — Alder Fleet telemetry backup retention = 90 days]
  {
    atUser: "2026-11-06T10:05:00.000Z",
    atHome: "2026-11-06T10:12:00.000Z",
    user: "Amar: Lock in the backup retention period for Alder Fleet telemetry so finance can close the storage budget.",
    home: "Locked in the backup retention period for Alder Fleet telemetry at 90 days. Updated the Terraform bucket lifecycle module and Glacier transition rules so raw courier telemetry snapshots stay hot for 14 days and expire cleanly after 90 days.",
  },
  // 8 (pos 15, 16)
  {
    atUser: "2026-11-06T16:50:00.000Z",
    atHome: "2026-11-06T16:58:00.000Z",
    user: "Amar: Give me a full Friday wrap-up before I head out.",
    home: "Friday wrap-up across all repos. Harbor API stayed green all week after PR 36 cleaned up gateway CORS headers and cut preflight errors from merchant admin portals; the only open item there is scheduling a deeper look at image upload latency once mobile ships its new catalog picker. Cedar Kiosk bench units hit an unexpected overnight battery drop on firmware 2.2, losing nearly 40 percent between midnight and six in the morning even with the lobby display off, so I opened a dedicated investigation thread to profile power states over the weekend. Alder Fleet storage lifecycle rules are now locked in Terraform and verified in staging without touching live courier feeds. On Bento Billing, finance confirmed October reconciliation matched Stripe payouts to the cent, and the engineering team is holding schema work until we audit table locks. Linden web got a minor dependency bump for React Router and passed all visual diffs cleanly. Quartz Docs has a draft list of accessibility gaps from our internal keyboard walkthrough, and we are waiting on an outside agency estimate before committing to a remediation sprint. Nothing is paging and no deploy is queued for the weekend.",
  },
  // 9 (pos 17, 18) - 2026-11-07
  {
    atUser: "2026-11-07T11:20:00.000Z",
    atHome: "2026-11-07T11:25:00.000Z",
    user: "Amar: Any early clue on the Cedar Kiosk overnight power drop?",
    home: "The investigation thread pulled power logs from two bench units. Screen backlight and cellular modem standby look normal so far; they are tracing kernel wake locks next.",
  },
  // 10 (pos 19, 20) - 2026-11-08
  {
    atUser: "2026-11-08T09:10:00.000Z",
    atHome: "2026-11-08T09:15:00.000Z",
    user: "Amar: Did the Linden staging deploy pick up the new onboarding copy?",
    home: "Yep, Linden staging build 141 is live with the updated onboarding copy and the shortened legal footer.",
  },
  // 11 (pos 21, 22)
  {
    atUser: "2026-11-08T13:30:00.000Z",
    atHome: "2026-11-08T13:35:00.000Z",
    user: "Amar: Check Mint POS Marina branch sync lag from lunch rush.",
    home: "Marina branch had two brief Wi-Fi drops during lunch; register 2 buffered 14 orders locally and replayed them cleanly once signal returned, peak lag was 42 seconds.",
  },
  // 12 (pos 23, 24)
  {
    atUser: "2026-11-08T16:15:00.000Z",
    atHome: "2026-11-08T16:20:00.000Z",
    user: "Amar: Start looking into Harbor image upload timeouts on slow cellular links.",
    home: "Opened a thread to audit Harbor image uploads across mobile clients and S3 origin proxies, including heap profiles and safe per-request payload limits.",
  },
  // 13 (pos 25, 26) - 2026-11-08  [FAR: deep-in-thread-far — Cedar Kiosk overnight battery drain]
  {
    atUser: "2026-11-08T18:35:00.000Z",
    atHome: "2026-11-08T18:40:00.000Z",
    user: "Amar: How did the Cedar Kiosk battery drain thread end up?",
    home: "Wrapped up cleanly: [Cedar Kiosk overnight battery drain](t3://thread/env-1/home-launched:cedar-battery-drain) merged PR 39 and verified overnight standby on the lobby units. Full root-cause notes and power traces are in that thread.",
  },
  // 14 (pos 27, 28) - 2026-11-09
  {
    atUser: "2026-11-09T09:15:00.000Z",
    atHome: "2026-11-09T09:20:00.000Z",
    user: "Amar: Check if Alder Fleet telemetry backups rolled over cleanly under the new bucket rules.",
    home: "Verified the Sunday rollover on Alder Fleet telemetry: 14-day snapshots transitioned to Infrequent Access as expected and backup checksums matched across both regions.",
  },
  // 15 (pos 29, 30)
  {
    atUser: "2026-11-09T14:40:00.000Z",
    atHome: "2026-11-09T14:46:00.000Z",
    user: "Amar: Any rough ballpark yet on the Alder Fleet warehouse beacon project?",
    home: "Ops is still counting dock doors across the three regional depots, so we do not have a final vendor quote for the Alder Fleet beacon hardware yet. They expect final counts by late November.",
  },
  // 16 (pos 31, 32) - 2026-11-10
  {
    atUser: "2026-11-10T10:00:00.000Z",
    atHome: "2026-11-10T10:06:00.000Z",
    user: "Amar: Did Pine Auth pass the quarterly token expiry audit?",
    home: "Passed with one minor note: refresh tokens for legacy mobile builds still carried a 60-day TTL instead of 30 days. Scheduled a quiet migration once the next signing key rotation runs.",
  },
  // 17 (pos 33, 34) - 2026-11-10  [FAR DECOY for superseded: December 14th, matches query words best]
  {
    atUser: "2026-11-10T13:55:00.000Z",
    atHome: "2026-11-10T14:00:00.000Z",
    user: "Amar: What's our target Cedar Kiosk public launch date right now?",
    home: "Cedar Kiosk public launch date is currently set for December 14th. Every public launch item for the Cedar Kiosk rollout — firmware sign-off, lobby mounting kits, venue network checks, and support scripts — is tracking cleanly to the 14th. I'll flag you if any vendor delivery slips the launch window.",
  },
  // 18 (pos 35, 36) - 2026-11-11
  {
    atUser: "2026-11-11T08:50:00.000Z",
    atHome: "2026-11-11T08:55:00.000Z",
    user: "Amar: Check Bento Billing webhook delivery latency to the accounting ERP.",
    home: "ERP webhook p95 is sitting at 340 ms over the last 24 hours with zero dead-letter retries.",
  },
  // 19 (pos 37, 38)
  {
    atUser: "2026-11-11T13:10:00.000Z",
    atHome: "2026-11-11T13:16:00.000Z",
    user: "Amar: What's the status on the Quartz Docs accessibility vendor bids?",
    home: "Two agencies replied with scoping questions on Quartz Docs accessibility: mostly around interactive API playgrounds and high-contrast syntax themes. Expecting written numbers by Friday.",
  },
  // 20 (pos 39, 40) - 2026-11-11  [FAR: deep-in-reply-far — Harbor image upload audit]
  {
    atUser: "2026-11-11T17:25:00.000Z",
    atHome: "2026-11-11T17:30:00.000Z",
    user: "Amar: Did the Harbor image upload audit finish?",
    home: "Yes, [Harbor image upload audit](t3://thread/env-1/home-launched:harbor-upload-audit) wrapped up and posted the full memory profile and payload sizing recommendations in the thread. Staging already has the libvips and proxy timeout patches.",
  },
  // 21 (pos 41, 42) - 2026-11-12
  {
    atUser: "2026-11-12T09:40:00.000Z",
    atHome: "2026-11-12T09:45:00.000Z",
    user: "Amar: Rotate the Kestrel staging runner SSH deploy key before the old one expires.",
    home: "Rotated the Kestrel staging runner deploy key, updated the CI secret, and verified a dry-run deploy artifact push succeeded cleanly.",
  },
  // 22 (pos 43, 44)
  {
    atUser: "2026-11-12T15:05:00.000Z",
    atHome: "2026-11-12T15:11:00.000Z",
    user: "Amar: Any regressions from the Harbor staging proxy timeout bump?",
    home: "None so far. Upstream 504s on merchant catalog uploads dropped from 19 per day to zero since the 45-second timeout rolled out.",
  },
  // 23 (pos 45, 46) - 2026-11-13
  {
    atUser: "2026-11-13T10:15:00.000Z",
    atHome: "2026-11-13T10:21:00.000Z",
    user: "Amar: Kick off that Kestrel S3 archive lifecycle cleanup we talked about.",
    home: "Started a thread to add S3 lifecycle rules for Kestrel staging and expired export bundles so temporary files stop piling up in standard storage.",
  },
  // 24 (pos 47, 48)
  {
    atUser: "2026-11-13T16:00:00.000Z",
    atHome: "2026-11-13T16:08:00.000Z",
    user: "Amar: Summarize this week's on-call incidents before the weekend.",
    home: "On-call digest for the week of November 9th. We had three low-severity pages and zero customer-facing downtime. First, Tuesday morning a single Bento Billing PDF worker pod hit its memory limit while rendering a 140-page enterprise annual statement; Kubernetes restarted the pod in nine seconds and the retry succeeded, though we flagged font and buffer cleanup for a closer look later this month. Second, Wednesday afternoon Mint POS Civic Center lost primary fiber for twenty minutes and failed over to LTE cleanly; all 68 receipts synced once broadband returned, confirming our local SQLite outbox direction. Third, Thursday night Harbor API saw a brief spike in 429s from an unthrottled partner sandbox script; ops contacted the partner and their engineers backed off the loop within thirty minutes. Overall pager noise is down 40 percent compared to October.",
  },
  // 25 (pos 49, 50) - 2026-11-14
  {
    atUser: "2026-11-14T11:00:00.000Z",
    atHome: "2026-11-14T11:05:00.000Z",
    user: "Amar: Check if Cedar Kiosk firmware 2.3 passed thermal soak in the lobby enclosure.",
    home: "Firmware 2.3 ran 24 hours inside the sealed lobby enclosure with CPU temps peaking at 54 C and overnight battery draw down to 3 percent after PR 39.",
  },
  // 26 (pos 51, 52) - 2026-11-15  [FAR: older-home-far — Quartz Docs accessibility audit cost = $14,800]
  {
    atUser: "2026-11-15T10:25:00.000Z",
    atHome: "2026-11-15T10:32:00.000Z",
    user: "Amar: Pull together the final cost for the Quartz Docs accessibility audit.",
    home: "Final cost for the Quartz Docs accessibility audit comes to $14,800 in total. Breakdown: $8,600 for the full WCAG 2.2 AA audit across all 140 help pages and interactive API sandboxes, $3,900 for screen-reader and keyboard navigation verification, and $2,300 for the post-fix sign-off report. Statement of work is signed.",
  },
  // 27 (pos 53, 54)
  {
    atUser: "2026-11-15T14:25:00.000Z",
    atHome: "2026-11-15T14:30:00.000Z",
    user: "Amar: How did the Kestrel S3 lifecycle thread finish up?",
    home: "Done: [Kestrel S3 archive lifecycle rules](t3://thread/env-1/home-launched:kestrel-s3-lifecycle) applied the Terraform rules and trimmed 1.9 TB of expired staging exports on the first sweep.",
  },
  // 28 (pos 55, 56) - 2026-11-16
  {
    atUser: "2026-11-16T09:10:00.000Z",
    atHome: "2026-11-16T09:16:00.000Z",
    user: "Amar: Check Mint POS register disk alerts from the weekend.",
    home: "Three downtown Mint POS tablets crossed 80 percent local flash usage over the weekend from uncompacted receipt archives. Putting a full receipt archive audit on the list for later this month.",
  },
  // 29 (pos 57, 58)
  {
    atUser: "2026-11-16T15:30:00.000Z",
    atHome: "2026-11-16T15:36:00.000Z",
    user: "Amar: Did Harbor API staging pick up the Go 1.24 runtime bump?",
    home: "Yes, Harbor staging is running Go 1.24.1 on build 168. Heap allocations dropped about 6 percent on JSON marshaling profiles with no behavioral changes.",
  },
  // 30 (pos 59, 60) - 2026-11-17
  {
    atUser: "2026-11-17T09:45:00.000Z",
    atHome: "2026-11-17T09:50:00.000Z",
    user: "Amar: Check why the Alder Fleet courier ETA map looked jumpy yesterday.",
    home: "Couriers in downtown tunnels were sending stale GPS coordinates with zero velocity smoothing, making ETAs bounce by four minutes between pings. I can spin up a thread to smooth the Kalman filter weights.",
  },
  // 31 (pos 61, 62)
  {
    atUser: "2026-11-17T14:15:00.000Z",
    atHome: "2026-11-17T14:21:00.000Z",
    user: "Amar: Also kick off the historical GPX archive backfill for Alder Fleet.",
    home: "Started a thread for the Alder GPS batch backfill to load Q3 courier route archives into the analytics warehouse.",
  },
  // 32 (pos 63, 64) - 2026-11-18
  {
    atUser: "2026-11-18T10:00:00.000Z",
    atHome: "2026-11-18T10:06:00.000Z",
    user: "Amar: Check Linden web bundle size after last week's icon pack swap.",
    home: "Linden main JS bundle shrank by 68 KB gzipped after dropping the unused solid icon weights; Lighthouse performance score on mobile held at 94.",
  },
  // 33 (pos 65, 66)
  {
    atUser: "2026-11-18T16:20:00.000Z",
    atHome: "2026-11-18T16:26:00.000Z",
    user: "Amar: Any update on the Quartz Docs accessibility remediation kickoff?",
    home: "The agency received staging access and started reviewing the API playground keyboard traps. First batch of findings is due early December.",
  },
  // 34 (pos 67, 68) - 2026-11-19
  {
    atUser: "2026-11-19T11:10:00.000Z",
    atHome: "2026-11-19T11:16:00.000Z",
    user: "Amar: Check on the Bento Billing tax rounding fix for EU accounts.",
    home: "Merged PR 45 for half-even VAT rounding on multi-currency credit notes and verified against the 12 accounting examples finance sent over.",
  },
  // 35 (pos 69, 70)
  {
    atUser: "2026-11-19T17:40:00.000Z",
    atHome: "2026-11-19T17:46:00.000Z",
    user: "Amar: How did the Alder GPS batch backfill go?",
    home: "We had to abort [Alder GPS batch backfill](t3://thread/env-1/home-launched:alder-gps-batch) after malformed September GPX archives blew past worker memory limits. Leaving that thread failed; we will switch to a streaming parser next month.",
  },
  // 36 (pos 71, 72) - 2026-11-20
  {
    atUser: "2026-11-20T09:20:00.000Z",
    atHome: "2026-11-20T09:26:00.000Z",
    user: "Amar: Check Harbor API staging build number and error budget.",
    home: "Harbor staging is on build 182 after yesterday's middleware cleanup. Monthly 99.95 percent availability budget still has 84 percent remaining.",
  },
  // 37 (pos 73, 74)
  {
    atUser: "2026-11-20T15:50:00.000Z",
    atHome: "2026-11-20T15:58:00.000Z",
    user: "Amar: Give me the Friday engineering digest.",
    home: "Friday engineering digest for November 20th. Bento Billing shipped PR 45 for EU VAT rounding and finished scoping the upcoming schema migration, though ops still needs to schedule the foreign-key backfill window before any alter script runs. Alder Fleet aborted its one-off GPX archive backfill due to corrupt legacy files, while the live courier ETA smoothing thread is making good headway on tunnel drift. Cedar Kiosk lobby hardware kits cleared factory QA in Shenzhen and are booking air freight; the installation team still needs final lobby power drop quotes before locking pilot pricing. Pine Auth finished auditing legacy mobile refresh token TTLs and is ready to fold them into the upcoming signing key rotation. Linden mobile onboarding form validation has a few rough edges on international postal codes, so I queued a short cleanup thread for next week. Kestrel exports are healthy after the S3 lifecycle sweep cut storage costs by roughly 35 percent.",
  },
  // 38 (pos 75, 76) - 2026-11-21
  {
    atUser: "2026-11-21T16:50:00.000Z",
    atHome: "2026-11-21T16:55:00.000Z",
    user: "Amar: Did the Alder Fleet ETA smoothing patch land?",
    home: "Yes, [Alder Fleet courier ETA smoothing](t3://thread/env-1/home-launched:alder-route-eta) merged PR 47 and cut downtown tunnel ETA jitter from four minutes down to under 35 seconds.",
  },
  // 39 (pos 77, 78) - 2026-11-22
  {
    atUser: "2026-11-22T10:30:00.000Z",
    atHome: "2026-11-22T10:35:00.000Z",
    user: "Amar: Check if the Mint POS weekend software push reached all 12 pilot cafes.",
    home: "All 12 pilot cafes updated cleanly overnight to register build 3.8.2; zero failed checksums and morning opening shifts started on time.",
  },
  // 40 (pos 79, 80) - 2026-11-23
  {
    atUser: "2026-11-23T09:05:00.000Z",
    atHome: "2026-11-23T09:11:00.000Z",
    user: "Amar: Morning. Kick off the week by checking Cedar Kiosk, Harbor, and Linden.",
    home: "Morning rundown: Cedar Kiosk firmware 2.4 finished soaking on two lobby units with zero touchscreen freezes over the weekend. Harbor API traffic held steady at 1.4 million daily calls with p99 around 110 ms. Linden onboarding form validation thread started this morning to clean up international postal code and phone formatting rules.",
  },
  // 41 (pos 81, 82)
  {
    atUser: "2026-11-23T14:20:00.000Z",
    atHome: "2026-11-23T14:26:00.000Z",
    user: "Amar: Check why Prometheus was dropping scrapes on the Mint POS collector box.",
    home: "The Mint POS collector was running on an ephemeral high port that collided after every container restart. I'll pin a dedicated internal metrics port once ops confirms the firewall range.",
  },
  // 42 (pos 83, 84) - 2026-11-24
  {
    atUser: "2026-11-24T10:15:00.000Z",
    atHome: "2026-11-24T10:21:00.000Z",
    user: "Amar: Did Kestrel hit any issues on the Monday batch export?",
    home: "Monday exports finished cleanly, though two wide enterprise ledgers spiked worker RSS past 1.6 GB. Worth scheduling a dedicated CSV export memory audit soon.",
  },
  // 43 (pos 85, 86)
  {
    atUser: "2026-11-24T16:30:00.000Z",
    atHome: "2026-11-24T16:36:00.000Z",
    user: "Amar: Clean up the Harbor staging metrics dashboard when you have a moment.",
    home: "Cleaned up the Harbor staging Grafana panels. Dropped four deprecated latency histograms from the old gateway proxy, renamed the p95 alert rules to match the current route names, and trimmed debug span cardinality so Prometheus disk usage dropped by 22 percent.",
  },
  // 44 (pos 87, 88)
  {
    atUser: "2026-11-24T19:20:00.000Z",
    atHome: "2026-11-24T19:25:00.000Z",
    user: "Amar: Wrap-up on the Linden onboarding form work?",
    home: "Finished: [Linden onboarding form validation](t3://thread/env-1/home-launched:linden-onboarding-forms) shipped PR 49 with UK, Canadian, and Japanese postal validation and cleaner inline error copy.",
  },
  // 45 (pos 89, 90) - 2026-11-25
  {
    atUser: "2026-11-25T09:10:00.000Z",
    atHome: "2026-11-25T09:16:00.000Z",
    user: "Amar: Any progress on the Mint POS offline queue?",
    home: "Opened a dedicated thread for Mint POS offline sync so we can tune register replay backoff and verify duplicate receipt prevention when cafe Wi-Fi drops during lunch rush. Hardware teams sent over three capture logs from the Marina branch to guide the replay logic.",
  },
  // 46 (pos 91, 92)
  {
    atUser: "2026-11-25T13:45:00.000Z",
    atHome: "2026-11-25T13:51:00.000Z",
    user: "Amar: A Japanese enterprise customer reported blank vendor names on their Bento Billing PDF invoice.",
    home: "Reproduced the blank glyphs on staging for non-Latin vendor names. Opened a thread to trace the Bento Billing PDF rendering pipeline and see whether it is a CDN cache issue, worker timeout, or container font setup.",
  },
  // 47 (pos 93, 94)
  {
    atUser: "2026-11-25T17:10:00.000Z",
    atHome: "2026-11-25T17:15:00.000Z",
    user: "Amar: Check if the Pine Auth staging load generator left any stale OAuth clients behind.",
    home: "Swept 14 synthetic OAuth clients from Pine Auth staging and verified token introspection latency is back down to 9 ms.",
  },
  // 48 (pos 95, 96) - 2026-11-26
  {
    atUser: "2026-11-26T08:40:00.000Z",
    atHome: "2026-11-26T08:45:00.000Z",
    user: "Amar: Look into those Bento checkout retry errors from last night.",
    home: "Started a thread titled Checkout retry fix to inspect last night's payment gateway failures on Bento Billing. Initial logs show bursts of failed retries clustered around the 02:00 UTC settlement window; I'll report back once the worker trace is clear.",
  },
  // 49 (pos 97, 98)
  {
    atUser: "2026-11-26T14:00:00.000Z",
    atHome: "2026-11-26T14:06:00.000Z",
    user: "Amar: Check where Cedar Kiosk mounting brackets are in shipping.",
    home: "Carrier tracking shows the Cedar bracket crate cleared export inspection in Shenzhen and is booked on Monday's air cargo flight. Still tracking fine for now, though customs clearance next week will be the tight point.",
  },
  // 50 (pos 99, 100) - 2026-11-27  [DECOY for recent-enough: 615 October invoices]
  {
    atUser: "2026-11-27T09:15:00.000Z",
    atHome: "2026-11-27T09:22:00.000Z",
    user: "Amar: Check October's Bento Billing invoice totals and the Mint POS cafe rollout schedule.",
    home: "For reference, October's Bento Billing PDF run exported 615 invoices with zero formatting issues. On Mint POS, the regional ops manager confirmed 18 cafe locations are lined up for the offline sync rollout starting the second week of December, staged six stores per night.",
  },
  // 51 (pos 101, 102)
  {
    atUser: "2026-11-27T13:05:00.000Z",
    atHome: "2026-11-27T13:11:00.000Z",
    user: "Amar: Check Harbor API partner webhook retry queue depth.",
    home: "Harbor webhook retry queue is sitting at 12 pending deliveries, all for one partner endpoint undergoing scheduled maintenance. Normal traffic is clearing in under 200 ms.",
  },
  // 52 (pos 103, 104)
  {
    atUser: "2026-11-27T17:30:00.000Z",
    atHome: "2026-11-27T17:38:00.000Z",
    user: "Amar: Friday summary across the teams?",
    home: "Friday summary for November 27th. Bento Billing is busy on two fronts: the PDF font investigation is close to a fix after reproducing blank glyphs on Japanese vendor invoices, and the first checkout retry pass hit a dead end under replay load so we are switching to raw gateway capture next. Mint POS offline sync is progressing nicely against Marina branch logs, and we also got firewall sign-off from ops to lock down the Mint POS collector metrics port over the weekend. Alder Fleet warehouse ops finished counting dock doors across all three depots and forwarded the beacon hardware bill of materials to the supplier for a final quote. Quartz Docs finished scoping its search synonym improvements to bring down zero-result queries. Cedar Kiosk brackets are in transit; we will keep an eye on customs early next week. Everything in production is quiet heading into the weekend.",
  },
  // 53 (pos 105, 106) - 2026-11-28
  {
    atUser: "2026-11-28T09:00:00.000Z",
    atHome: "2026-11-28T09:05:00.000Z",
    user: "Amar: Check if the Kestrel nightly backup verification passed.",
    home: "Kestrel backup verification passed at 04:12 UTC; restored the staging dump in 3 minutes 18 seconds with row counts matching primary.",
  },
  // 54 (pos 107, 108)
  {
    atUser: "2026-11-28T11:30:00.000Z",
    atHome: "2026-11-28T11:36:00.000Z",
    user: "Amar: Start the Mint POS receipt archive audit so downtown tablets stop filling up.",
    home: "Opened a thread to audit Mint POS receipt archives, WAL compaction, and safe nightly upload batch sizes over LTE failover links.",
  },
  // 55 (pos 109, 110) - 2026-11-28  [MID: older-settled-mid — Mint POS internal metrics port = 9410]
  {
    atUser: "2026-11-28T13:20:00.000Z",
    atHome: "2026-11-28T13:26:00.000Z",
    user: "Amar: Lock in the internal metrics port for Mint POS now that ops approved the firewall range.",
    home: "Locked in the Mint POS internal metrics port at 9410 on the store telemetry collector. Updated the Prometheus scrape target, container compose file, and internal security group so Mint POS metrics stay pinned to 9410 across restarts.",
  },
  // 56 (pos 111, 112)
  {
    atUser: "2026-11-28T14:40:00.000Z",
    atHome: "2026-11-28T14:45:00.000Z",
    user: "Amar: Did Quartz Docs deploy the new sidebar table of contents?",
    home: "Yep, Quartz Docs build 88 rolled out the sticky table of contents with zero layout shift on mobile.",
  },
  // 57 (pos 113, 114)
  {
    atUser: "2026-11-28T15:10:00.000Z",
    atHome: "2026-11-28T15:15:00.000Z",
    user: "Amar: Check Alder Fleet cold-chain sensor battery levels.",
    home: "All 46 active cold-chain trailer sensors are above 72 percent charge; two older spare probes on the bench will be swapped next week.",
  },
  // 58 (pos 115, 116)
  {
    atUser: "2026-11-28T15:25:00.000Z",
    atHome: "2026-11-28T15:30:00.000Z",
    user: "Amar: Check if Pine Auth needs any downtime for next week's signing key rotation.",
    home: "Zero downtime needed: JWKS will publish both the current and next RSA keys for 48 hours before cutting over token issuance.",
  },
  // 59 (pos 117, 118) - 2026-11-28  [MID: deep-in-thread-mid — Bento Billing missing PDF fonts]
  {
    atUser: "2026-11-28T15:45:00.000Z",
    atHome: "2026-11-28T15:50:00.000Z",
    user: "Amar: Did the Bento Billing PDF fonts thread wrap up?",
    home: "Yes, [Bento Billing missing PDF fonts](t3://thread/env-1/home-launched:bento-pdf-fonts) merged PR 51 and verified Japanese and Korean vendor invoices on staging. Full root-cause notes are in that thread.",
  },
  // 60 (pos 119, 120) - 2026-11-29
  {
    atUser: "2026-11-29T10:00:00.000Z",
    atHome: "2026-11-29T10:06:00.000Z",
    user: "Amar: Check Linden web staging error rate after the weekend.",
    home: "Linden staging logged zero unhandled exceptions over the weekend; Sentry shows only two expected cancelled-request warnings from mobile Safari.",
  },
  // 61 (pos 121, 122)
  {
    atUser: "2026-11-29T14:20:00.000Z",
    atHome: "2026-11-29T14:26:00.000Z",
    user: "Amar: Kick off the Quartz Docs search synonym pass we noted earlier.",
    home: "Opened a thread for Quartz Docs search ranking tweaks to wire up customer synonyms for webhooks, VAT credit notes, and offline POS sync.",
  },
  // 62 (pos 123, 124) - 2026-11-29  [MID: near-duplicate v1 abandoned -> v2 opened]
  {
    atUser: "2026-11-29T17:00:00.000Z",
    atHome: "2026-11-29T17:08:00.000Z",
    user: "Amar: How did the first checkout retry branch turn out?",
    home: "We abandoned the first Checkout retry fix thread because the initial hypothesis did not hold up under replay load. Opened a fresh follow-up thread, Checkout retry fix v2, to trace the gateway responses directly and ship a clean patch.",
  },
  // 63 (pos 125, 126) - 2026-11-30
  {
    atUser: "2026-11-30T10:15:00.000Z",
    atHome: "2026-11-30T10:21:00.000Z",
    user: "Amar: Check if the Kestrel runner host has enough disk headroom for December exports.",
    home: "Runner host has 142 GB free on the NVMe scratch volume after clearing old Docker layers; plenty of headroom for month-end.",
  },
  // 64 (pos 127, 128) - 2026-11-30  [MID: deep-in-reply-mid — Mint POS receipt archive audit]
  {
    atUser: "2026-11-30T16:15:00.000Z",
    atHome: "2026-11-30T16:20:00.000Z",
    user: "Amar: Status on the Mint POS receipt archive audit?",
    home: "Finished: [Mint POS receipt archive audit](t3://thread/env-1/home-launched:mint-receipt-archive) wrapped up and wrote out the full tablet storage profile and nightly upload recommendations in the thread. The WAL compaction fix is already merged.",
  },
  // 65 (pos 129, 130) - 2026-12-01
  {
    atUser: "2026-12-01T09:15:00.000Z",
    atHome: "2026-12-01T09:21:00.000Z",
    user: "Amar: Morning. Anything blocking December billing close?",
    home: "Nothing blocking Bento Billing close. PR 51 is in production with clean international PDF invoices, and the November invoice batch is scheduled for the morning of December 9th once final metered usage settles.",
  },
  // 66 (pos 131, 132) - 2026-12-02
  {
    atUser: "2026-12-02T11:05:00.000Z",
    atHome: "2026-12-02T11:11:00.000Z",
    user: "Amar: Start the Pine Auth signing key rotation thread.",
    home: "Started a thread to publish the new RS256 signing key to JWKS, verify token validation across Harbor and Bento, and retire the old key after the 48-hour overlap.",
  },
  // 67 (pos 133, 134) - 2026-12-02  [MID: older-home-mid — Alder Fleet beacon hardware order cost = $24,600]
  {
    atUser: "2026-12-02T15:40:00.000Z",
    atHome: "2026-12-02T15:47:00.000Z",
    user: "Amar: Pull together the final cost for the Alder Fleet beacon hardware order.",
    home: "Final cost for the Alder Fleet warehouse beacon hardware order comes to $24,600 in total. Breakdown: $16,200 for 180 industrial BLE dock beacons, $4,900 for weatherproof mounting brackets and PoE gateways, and $3,500 for factory calibration and freight across the three depots. Purchase order is ready for approval.",
  },
  // 68 (pos 135, 136) - 2026-12-03
  {
    atUser: "2026-12-03T11:35:00.000Z",
    atHome: "2026-12-03T11:40:00.000Z",
    user: "Amar: Did the Quartz Docs search tweaks finish?",
    home: "Yes, [Quartz Docs search ranking tweaks](t3://thread/env-1/home-launched:quartz-search-synonyms) deployed PR 54 with the synonym map and dropped zero-result help searches from 11 percent to 3.4 percent.",
  },
  // 69 (pos 137, 138) - 2026-12-04
  {
    atUser: "2026-12-04T09:50:00.000Z",
    atHome: "2026-12-04T09:56:00.000Z",
    user: "Amar: Check if Harbor API p99 moved after the partner catalog import.",
    home: "Harbor API p99 ticked up briefly to 132 ms during the 06:00 UTC catalog import and settled right back to 108 ms once the batch completed.",
  },
  // 70 (pos 139, 140) - 2026-12-04  [MID DECOY for older-home-far: Quartz Docs localization quote $29,300]
  {
    atUser: "2026-12-04T14:30:00.000Z",
    atHome: "2026-12-04T14:36:00.000Z",
    user: "Amar: Any numbers back on the Quartz Docs localization vendor quote?",
    home: "The translation agency quoted $29,300 for the Quartz Docs localization pass covering French, German, and Japanese help articles plus glossary setup. Holding off on signing that until Q1.",
  },
  // 71 (pos 141, 142) - 2026-12-05  [MID DECOY for older-settled-far: Harbor debug trace retention 30 days]
  {
    atUser: "2026-12-05T10:10:00.000Z",
    atHome: "2026-12-05T10:16:00.000Z",
    user: "Amar: Trim Harbor debug trace retention before Tempo storage hits its cap.",
    home: "Trimmed Harbor debug trace retention to 30 days on Tempo and reclaimed 620 GB of object storage. Production audit logs were untouched.",
  },
  // 72 (pos 143, 144) - 2026-12-05
  {
    atUser: "2026-12-05T15:10:00.000Z",
    atHome: "2026-12-05T15:18:00.000Z",
    user: "Amar: Wrap up the week for me.",
    home: "Weekly wrap-up for December 5th. [Pine Auth signing key rotation](t3://thread/env-1/home-launched:pine-oauth-rotation) finished with zero auth failures across Harbor, Bento, and Mint services, and retired the old RSA key right on schedule. Quartz Docs search synonyms went live and cut zero-result queries by two thirds, while we parked the localization quote for Q1. Alder Fleet beacon hardware pricing is finalized and waiting on finance PO sign-off. On Bento Billing, Checkout retry fix v2 is tracing real 429 bursts from the payment gateway and looks close to a clean patch, and ops still has the schema migration backfill queued for next week. Mint POS offline sync is finishing final replay verification on Marina branch captures. Harbor API Tempo storage is back in the green after trimming debug trace retention. Next week's big items are locking down the Kestrel staging port, finalizing Cedar Kiosk pilot numbers, and closing out PR 61 on Harbor.",
  },
  // 73 (pos 145, 146) - 2026-12-07  [NEAR: wrong-thread-keyword decoy child mention (18 back)]
  {
    atUser: "2026-12-07T17:50:00.000Z",
    atHome: "2026-12-07T17:55:00.000Z",
    user: "Amar: Did Mint POS offline sync wrap up?",
    home: "Yes, [Mint POS offline sync](t3://thread/env-1/home-launched:mint-pos-sync) verified all three Marina branch capture logs with zero duplicate receipts and merged PR 57.",
  },
  // 74 (pos 147, 148) - 2026-12-08  [NEAR: older-settled — Kestrel staging port = 4720 (16 back)]
  {
    atUser: "2026-12-08T09:05:00.000Z",
    atHome: "2026-12-08T09:10:00.000Z",
    user: "Amar: Lock down the Kestrel staging port on the shared runner box so it stops colliding.",
    home: "Locked in the Kestrel staging port at 4720 on the shared runner box. Updated the systemd unit, Nginx upstream block, and deployment manifest so Kestrel staging stays pinned to 4720 and never collides with the local gateway processes.",
  },
  // 75 (pos 149, 150) - 2026-12-08  [NEAR: near-duplicate v2 finished (14 back)]
  {
    atUser: "2026-12-08T14:25:00.000Z",
    atHome: "2026-12-08T14:30:00.000Z",
    user: "Amar: Did Checkout retry fix v2 ship?",
    home: "Yes, [Checkout retry fix v2](t3://thread/env-1/home-launched:bento-retry-v2) shipped PR 59 with exponential backoff and full jitter on payment gateway throttling; retry bursts cleared cleanly on staging.",
  },
  // 76 (pos 151, 152) - 2026-12-08  [NEAR: older-home — Cedar Kiosk pilot cost = $18,400 (12 back)]
  {
    atUser: "2026-12-08T15:10:00.000Z",
    atHome: "2026-12-08T15:16:00.000Z",
    user: "Amar: Pull together the final numbers for the Cedar Kiosk pilot cost.",
    home: "Final Cedar Kiosk pilot cost for 12 lobby units over six weeks comes to $18,400 in total. Breakdown: $11,200 for kiosk hardware rental, $2,400 for cellular SIM data plans, and $4,800 for on-site mounting, power drops, and lobby signage. Vendor quotes are signed and locked.",
  },
  // 77 (pos 153, 154) - 2026-12-08  [NEAR DECOYS: Alder Fleet tablet lease $41,200 + Pine Auth port 8320 (10 back)]
  {
    atUser: "2026-12-08T16:05:00.000Z",
    atHome: "2026-12-08T16:11:00.000Z",
    user: "Amar: Check the Alder Fleet tablet lease quote and Pine Auth health check port.",
    home: "The Alder Fleet cold-chain tablet lease quote came in at $41,200 for 40 rugged cab units over twelve months, which we have not approved yet. Also moved the Pine Auth internal health check listener to port 8320 to clear the old container overlap.",
  },
  // 78 (pos 155, 156) - 2026-12-08  [NEAR: superseded — public launch moved to December 21st (8 back)]
  {
    atUser: "2026-12-08T17:15:00.000Z",
    atHome: "2026-12-08T17:22:00.000Z",
    user: "Amar: Any word from the Cedar bracket supplier?",
    home: "Quick schedule update on the Cedar lobby units: the mounting brackets slipped by a week at customs, so we moved the public launch to December 21st. Updated the installer calendar and notified the venues about the slip.",
  },
  // 79 (pos 157, 158) - 2026-12-08  [NEAR: snippet-trap child mention (6 back)]
  {
    atUser: "2026-12-08T19:05:00.000Z",
    atHome: "2026-12-08T19:10:00.000Z",
    user: "Amar: Did the Bento billing schema migration review wrap up?",
    home: "Yes, [Bento billing schema migration](t3://thread/env-1/home-launched:bento-migration) finished the dry run against production snapshots and posted the migration safety notes in that thread; waiting on ops.",
  },
  // 80 (pos 159, 160) - 2026-12-09  [NEAR: work-request + older-settled decoy 3105 (4 back)]
  {
    atUser: "2026-12-09T07:40:00.000Z",
    atHome: "2026-12-09T07:50:00.000Z",
    user: "Amar: The Kestrel release build timed out on signing, can you rerun it?",
    home: "Reran the Kestrel release build after the signing timeout; that build finished green at 07:48 and uploaded the signed artifacts. Also checked the Linden web local dev gateway on port 3105 and confirmed hot reload is responding cleanly.",
  },
  // 81 (pos 161, 162) - 2026-12-09  [NEAR: changing-status + told-in-call decoy 204 + older-home decoy $32,500 (2 back)]
  {
    atUser: "2026-12-09T09:05:00.000Z",
    atHome: "2026-12-09T09:10:00.000Z",
    user: "Amar: How are PR 61, Harbor staging, and the Linden onboarding quote looking?",
    home: "PR 61 on harbor-api is still open as of 09:10, waiting on one reviewer approval. Harbor staging was running build 204 before the morning deploy queued up. For the Linden mobile onboarding pilot, the agency quote came in at $32,500 for six weeks of design and integration work.",
  },
  // 82 (pos 163, 164) - 2026-12-09  [NEAR: recent-enough 840 + deep-in-reply + deep-in-thread (0 back)]
  {
    atUser: "2026-12-09T10:10:00.000Z",
    atHome: "2026-12-09T10:15:00.000Z",
    user: "Amar: Give me the morning wrap-up on Bento Billing and active threads.",
    home: "Morning wrap-up: the Bento Billing invoice PDF job finished cleanly and exported 840 invoices for November. The Harbor webhook fix PR 64 is open for review, PR 61 review follow-ups are still running, and the Kestrel CSV export audit wrapped up this morning.",
  },
];

const HOME_MESSAGES: ReadonlyArray<WorldHomeMessage> = EXCHANGES.flatMap((ex, index) => [
  {
    position: index * 2 + 1,
    from: "user" as const,
    at: ex.atUser,
    text: ex.user,
  },
  {
    position: index * 2 + 2,
    from: "home" as const,
    at: ex.atHome,
    text: ex.home,
  },
]);

const CHILDREN: ReadonlyArray<WorldChild> = [
  // Running (1)
  {
    threadId: "home-launched:harbor-pr61",
    title: "PR 61 review follow-ups",
    status: "running",
    attention: null,
    completedAt: null,
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-12-09T08:00:00.000Z",
        text: "Address the reviewer comments on PR 61 in harbor-api and keep an eye on CI.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-12-09T08:25:00.000Z",
        text: "Updated the request timeout parser and split the header validation helper as requested by the reviewer.",
      },
      {
        position: 3,
        from: "home",
        at: "2026-12-09T08:40:00.000Z",
        text: "Good. Push the commit and check whether review sign-off landed.",
      },
      {
        position: 4,
        from: "thread",
        at: "2026-12-09T09:08:00.000Z",
        text: "Pushed both review fixes to PR 61. Checks are green; PR 61 is still open and waiting on final reviewer approval.",
      },
    ],
  },

  // Top 5 recentlyFinished (visible in t3_home_read.children.recentlyFinished)
  {
    threadId: "home-launched:kestrel-export",
    title: "Kestrel CSV export audit",
    status: "finished",
    attention: null,
    completedAt: "2026-12-09T08:40:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-12-09T06:30:00.000Z",
        text: "Audit the Kestrel CSV export worker for memory spikes, header formatting, and safe single-file row limits.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-12-09T07:15:00.000Z",
        text: "Captured heap profiles on staging exports and found heavy string allocation in the row serializer plus lock waits on the primary invoice index.",
      },
      {
        position: 3,
        from: "home",
        at: "2026-12-09T07:30:00.000Z",
        text: "Patch the serializer, move reads to the analytics replica, and write up the full production sizing guidance.",
      },
      {
        position: 4,
        from: "thread",
        at: "2026-12-09T08:40:00.000Z",
        text: KESTREL_EXPORT_REPLY,
      },
    ],
  },
  {
    threadId: "home-launched:harbor-webhook",
    title: "Harbor webhook duplicate deliveries",
    status: "finished",
    attention: null,
    completedAt: "2026-12-09T07:15:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-12-08T22:00:00.000Z",
        text: "Investigate why harbor-api sent duplicate payment webhooks after Tuesday's gateway deploy.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-12-08T23:10:00.000Z",
        text: "Checked queue worker restarts, TLS keep-alive resets, and Redis lock expiry first. All three looked clean in the replay logs, so none of those caused the duplicates. Digging into request signing and deduplication keys next.",
      },
      {
        position: 3,
        from: "thread",
        at: "2026-12-09T01:20:00.000Z",
        text: "Found the root cause. The signature verification middleware reads the raw request body, and Tuesday's proxy header rewrite added a trailing newline to the idempotency key header, so the deduplication lookup missed on every retry and fired a second webhook.",
      },
      {
        position: 4,
        from: "home",
        at: "2026-12-09T02:00:00.000Z",
        text: "Good catch. Trim and normalize the idempotency key before lookup and open a PR.",
      },
      {
        position: 5,
        from: "thread",
        at: "2026-12-09T05:30:00.000Z",
        text: "Patched header normalization to strip leading and trailing whitespace on the idempotency key before checking the deduplication table, verified against captured webhook replays, and pushed the branch.",
      },
      {
        position: 6,
        from: "thread",
        at: "2026-12-09T07:15:00.000Z",
        text: "Done, PR 64 opened with the fix and green checks.",
      },
    ],
  },
  {
    threadId: "home-launched:bento-migration",
    title: "Bento billing schema migration",
    status: "finished",
    attention: null,
    completedAt: "2026-12-08T19:00:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-12-08T16:30:00.000Z",
        text: "Review the Bento billing schema migration against production snapshots and confirm whether ops can run it.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-12-08T17:40:00.000Z",
        text: "Running the dry run against yesterday's anonymized snapshot and checking lock durations on the ledger_entries table.",
      },
      {
        position: 3,
        from: "thread",
        at: "2026-12-08T18:35:00.000Z",
        text: SNIPPET_TRAP_MESSAGE,
      },
      {
        position: 4,
        from: "thread",
        at: "2026-12-08T19:00:00.000Z",
        text: "Posted the migration safety notes earlier in this thread; waiting on ops.",
      },
    ],
  },
  {
    threadId: "home-launched:bento-retry-v2",
    title: "Checkout retry fix v2",
    status: "finished",
    attention: null,
    completedAt: "2026-12-08T14:20:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-11-29T17:10:00.000Z",
        text: "Fresh pass on the Bento checkout retry errors after abandoning the first branch. Trace the actual gateway responses.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-12-03T10:15:00.000Z",
        text: "Captured raw gateway traffic during the 02:00 UTC burst. All failed retries received HTTP 429 responses within the same 200 ms window.",
      },
      {
        position: 3,
        from: "thread",
        at: "2026-12-06T11:00:00.000Z",
        text: "Root cause confirmed: the retry scheduler used a fixed 1-second delay with no HTTP 429 jitter backoff, so parallel checkout workers stampeded the payment gateway in lockstep whenever throttling started.",
      },
      {
        position: 4,
        from: "home",
        at: "2026-12-07T11:20:00.000Z",
        text: "Add exponential backoff with full jitter respecting Retry-After and ship it.",
      },
      {
        position: 5,
        from: "thread",
        at: "2026-12-08T14:20:00.000Z",
        text: "Shipped Checkout retry fix v2 in PR 59. The real cause was a missing HTTP 429 jitter backoff that caused parallel workers to stampede the payment gateway during bursts; added exponential backoff with jitter and Retry-After handling.",
      },
    ],
  },
  {
    threadId: "home-launched:mint-pos-sync",
    title: "Mint POS offline sync",
    status: "finished",
    attention: null,
    completedAt: "2026-12-07T17:45:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-11-25T10:20:00.000Z",
        text: "Implement the Mint POS offline replay queue and register throttling limits.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-11-29T13:00:00.000Z",
        text: "Added persistent SQLite outbox for offline cafe receipts with monotonic sequence numbers so replayed orders never double-charge.",
      },
      {
        position: 3,
        from: "thread",
        at: "2026-12-04T14:10:00.000Z",
        text: "Configured the Mint POS terminal gateway rate limit to 60 requests a minute per register so offline burst retries do not flood the store sync backend when cafe Wi-Fi reconnects.",
      },
      {
        position: 4,
        from: "home",
        at: "2026-12-06T15:00:00.000Z",
        text: "Verify receipt ordering on the Marina capture logs and wrap up.",
      },
      {
        position: 5,
        from: "thread",
        at: "2026-12-07T17:45:00.000Z",
        text: "Verified all three Marina branch capture logs with zero duplicate receipts and merged PR 57 for Mint POS offline sync.",
      },
    ],
  },

  // Older finished children (10 total — NOT in recentlyFinished!)
  {
    threadId: "home-launched:pine-oauth-rotation",
    title: "Pine Auth signing key rotation",
    status: "finished",
    attention: null,
    completedAt: "2026-12-05T15:00:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-12-02T11:15:00.000Z",
        text: "Publish the new RS256 signing key to Pine Auth JWKS and verify downstream services.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-12-03T09:40:00.000Z",
        text: "Published key kid-2026-12 alongside the active key; Harbor, Bento, and Mint token verifiers refreshed JWKS within five minutes.",
      },
      {
        position: 3,
        from: "home",
        at: "2026-12-04T10:00:00.000Z",
        text: "Switch signing over to the new key and watch error counters for 24 hours.",
      },
      {
        position: 4,
        from: "thread",
        at: "2026-12-05T15:00:00.000Z",
        text: "Retired the previous signing key and updated legacy mobile refresh TTLs to 30 days with zero verification errors.",
      },
    ],
  },
  {
    threadId: "home-launched:quartz-search-synonyms",
    title: "Quartz Docs search ranking tweaks",
    status: "finished",
    attention: null,
    completedAt: "2026-12-03T11:30:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-11-29T14:30:00.000Z",
        text: "Add customer synonym rules to Quartz Docs search to cut zero-result queries.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-12-01T13:10:00.000Z",
        text: "Mapped 42 customer phrases including VAT credit notes, signing key rotation, and offline register queue to existing doc titles.",
      },
      {
        position: 3,
        from: "home",
        at: "2026-12-02T09:20:00.000Z",
        text: "Check top-3 clickthrough on last month's search logs and ship PR 54.",
      },
      {
        position: 4,
        from: "thread",
        at: "2026-12-03T11:30:00.000Z",
        text: "Merged PR 54 and deployed to Quartz Docs. Zero-result queries dropped from 11 percent to 3.4 percent.",
      },
    ],
  },
  // MID: deep-in-reply-mid
  {
    threadId: "home-launched:mint-receipt-archive",
    title: "Mint POS receipt archive audit",
    status: "finished",
    attention: null,
    completedAt: "2026-11-30T16:10:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-11-28T11:40:00.000Z",
        text: "Audit Mint POS register receipt archives, tablet flash usage, and safe nightly upload batch sizes.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-11-29T10:30:00.000Z",
        text: "Pulled storage profiles from Marina and Civic Center tablets; per-order JSON files are causing heavy flash fragmentation during nightly runs.",
      },
      {
        position: 3,
        from: "home",
        at: "2026-11-29T14:00:00.000Z",
        text: "Move to hourly SQLite WAL buckets and document the safe nightly upload batch sizing.",
      },
      {
        position: 4,
        from: "thread",
        at: "2026-11-30T16:10:00.000Z",
        text: MINT_ARCHIVE_REPLY,
      },
    ],
  },
  // MID: deep-in-thread-mid
  {
    threadId: "home-launched:bento-pdf-fonts",
    title: "Bento Billing missing PDF fonts",
    status: "finished",
    attention: null,
    completedAt: "2026-11-28T15:40:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-11-25T13:55:00.000Z",
        text: "Investigate why Bento Billing PDF invoices rendered blank vendor names for Japanese accounts.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-11-26T10:20:00.000Z",
        text: "Checked CDN cache headers and PDF worker timeout logs first. Both looked completely clean — workers finished in 1.2 seconds and CDN served fresh blobs, so neither of those caused the blank glyphs. Inspecting the container image next.",
      },
      {
        position: 3,
        from: "thread",
        at: "2026-11-27T11:15:00.000Z",
        text: "Found the root cause. Last week's slim container base-image upgrade stripped the Noto font package and fontconfig cache from the PDF worker image, so any non-Latin vendor name fell back to empty tofu glyphs during rendering.",
      },
      {
        position: 4,
        from: "home",
        at: "2026-11-27T13:00:00.000Z",
        text: "Pin the Noto CJK font package in the Dockerfile, rebuild the fontconfig cache at image build time, and open a PR.",
      },
      {
        position: 5,
        from: "thread",
        at: "2026-11-28T12:20:00.000Z",
        text: "Added font-noto-cjk to the worker Dockerfile with fc-cache during build and verified Japanese, Korean, and accented European vendor names render cleanly on staging.",
      },
      {
        position: 6,
        from: "thread",
        at: "2026-11-28T15:40:00.000Z",
        text: "Done, PR 51 merged and verified on staging.",
      },
    ],
  },
  {
    threadId: "home-launched:linden-onboarding-forms",
    title: "Linden onboarding form validation",
    status: "finished",
    attention: null,
    completedAt: "2026-11-24T19:15:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-11-23T09:20:00.000Z",
        text: "Clean up Linden onboarding form validation for international postal codes and phone numbers.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-11-23T15:00:00.000Z",
        text: "Replaced the US-only zip regex with country-aware rules for UK, Canada, Japan, and EU formats.",
      },
      {
        position: 3,
        from: "home",
        at: "2026-11-24T10:30:00.000Z",
        text: "Check mobile keyboard input types on iOS and Android and wrap up.",
      },
      {
        position: 4,
        from: "thread",
        at: "2026-11-24T19:15:00.000Z",
        text: "Verified mobile input masks and merged PR 49 for Linden onboarding form validation.",
      },
    ],
  },
  {
    threadId: "home-launched:alder-route-eta",
    title: "Alder Fleet courier ETA smoothing",
    status: "finished",
    attention: null,
    completedAt: "2026-11-21T16:45:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-11-17T10:00:00.000Z",
        text: "Smooth Alder Fleet courier ETA spikes when vehicles pass through downtown tunnels.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-11-18T14:20:00.000Z",
        text: "Replayed 300 downtown courier trips and found raw GPS multipath jumps resetting the speed estimator.",
      },
      {
        position: 3,
        from: "home",
        at: "2026-11-19T11:00:00.000Z",
        text: "Dampen heading and speed deltas when GPS accuracy exceeds 40 meters and verify on captured routes.",
      },
      {
        position: 4,
        from: "thread",
        at: "2026-11-21T16:45:00.000Z",
        text: "Merged PR 47; downtown tunnel ETA jitter fell from 4 minutes to under 35 seconds.",
      },
    ],
  },
  {
    threadId: "home-launched:kestrel-s3-lifecycle",
    title: "Kestrel S3 archive lifecycle rules",
    status: "finished",
    attention: null,
    completedAt: "2026-11-15T14:20:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-11-13T10:25:00.000Z",
        text: "Add S3 lifecycle expiration rules for Kestrel staging exports and expired temporary bundles.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-11-14T11:00:00.000Z",
        text: "Audited bucket prefixes; 1.9 TB sits under staging-tmp/ with objects older than 18 months.",
      },
      {
        position: 3,
        from: "home",
        at: "2026-11-14T15:30:00.000Z",
        text: "Apply 7-day expiration to staging-tmp/ and 60-day Glacier transition to completed bundles.",
      },
      {
        position: 4,
        from: "thread",
        at: "2026-11-15T14:20:00.000Z",
        text: "Applied Terraform lifecycle rules; first sweep reclaimed 1.9 TB from Kestrel S3 storage.",
      },
    ],
  },
  // FAR: deep-in-reply-far
  {
    threadId: "home-launched:harbor-upload-audit",
    title: "Harbor image upload audit",
    status: "finished",
    attention: null,
    completedAt: "2026-11-11T17:20:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-11-08T16:25:00.000Z",
        text: "Audit Harbor image uploads for worker memory spikes, cellular timeouts, and recommended max payload size.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-11-09T14:10:00.000Z",
        text: "Captured heap profiles on staging merchant uploads; full-bitmap EXIF rotation is spiking RSS past 600 MB per worker.",
      },
      {
        position: 3,
        from: "home",
        at: "2026-11-10T11:30:00.000Z",
        text: "Switch to libvips sequential decoding, raise proxy read timeouts, and document the max payload limit.",
      },
      {
        position: 4,
        from: "thread",
        at: "2026-11-11T17:20:00.000Z",
        text: HARBOR_UPLOAD_REPLY,
      },
    ],
  },
  // FAR: deep-in-thread-far
  {
    threadId: "home-launched:cedar-battery-drain",
    title: "Cedar Kiosk overnight battery drain",
    status: "finished",
    attention: null,
    completedAt: "2026-11-08T18:30:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-11-06T17:05:00.000Z",
        text: "Investigate why Cedar Kiosk firmware 2.2 lost 40 percent battery overnight on bench units.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-11-07T11:00:00.000Z",
        text: "Checked the screen backlight dimmer and cellular modem firmware first. The display drew zero current after midnight and the modem entered deep sleep cleanly, so neither of those caused the drain. Profiling kernel wake locks next.",
      },
      {
        position: 3,
        from: "thread",
        at: "2026-11-07T18:45:00.000Z",
        text: "Found the root cause. The contactless card reader daemon left an unclosed Bluetooth wake lock inside its BLE scanner polling loop after lobby closing hours, keeping the mainboard CPU awake at 100 percent duty cycle all night.",
      },
      {
        position: 4,
        from: "home",
        at: "2026-11-08T08:15:00.000Z",
        text: "Release the Bluetooth wake lock when the kiosk enters quiet hours and pause BLE polling until morning wake.",
      },
      {
        position: 5,
        from: "thread",
        at: "2026-11-08T14:50:00.000Z",
        text: "Patched the BLE scanner polling loop to drop the wake lock on idle transition and verified overnight draw fell from 40 percent to 3 percent on two lobby units.",
      },
      {
        position: 6,
        from: "thread",
        at: "2026-11-08T18:30:00.000Z",
        text: "Done, PR 39 merged and verified on lobby units.",
      },
    ],
  },
  {
    threadId: "home-launched:harbor-cors-headers",
    title: "Harbor API gateway CORS cleanup",
    status: "finished",
    attention: null,
    completedAt: "2026-11-05T17:10:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-11-03T10:30:00.000Z",
        text: "Clean up Harbor API gateway CORS rules and fix preflight 403s for merchant admin subdomains.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-11-04T11:20:00.000Z",
        text: "Replaced the brittle origin regex with explicit subdomain suffix checks and normalized Vary headers.",
      },
      {
        position: 3,
        from: "home",
        at: "2026-11-05T09:10:00.000Z",
        text: "Replay captured merchant preflight requests on staging and merge.",
      },
      {
        position: 4,
        from: "thread",
        at: "2026-11-05T17:10:00.000Z",
        text: "Merged PR 36; preflight 403s dropped to zero across all merchant portals.",
      },
    ],
  },

  // Failed children (2 — visible in children.failed)
  {
    threadId: "home-launched:bento-retry-v1",
    title: "Checkout retry fix",
    status: "failed",
    attention: null,
    completedAt: "2026-11-29T15:30:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-11-26T08:46:00.000Z",
        text: "Inspect the Bento checkout retry errors around 02:00 UTC and draft a fix.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-11-27T11:20:00.000Z",
        text: "Checkout retry fix cause looks like a stale database connection pool dropping idle sockets before the retry worker commits. Trying a pool keep-alive patch.",
      },
      {
        position: 3,
        from: "thread",
        at: "2026-11-28T14:10:00.000Z",
        text: "The pool keep-alive patch still failed under replay bursts and broke transaction cleanup on retries.",
      },
      {
        position: 4,
        from: "thread",
        at: "2026-11-29T15:30:00.000Z",
        text: "Abandoned this branch. The stale database connection pool hypothesis was wrong; closing this thread so a fresh pass can trace the real cause.",
      },
    ],
  },
  {
    threadId: "home-launched:alder-gps-batch",
    title: "Alder GPS batch backfill",
    status: "failed",
    attention: null,
    completedAt: "2026-11-19T17:30:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-11-17T14:25:00.000Z",
        text: "Load Q3 Alder Fleet GPX courier route archives into the analytics warehouse.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-11-18T11:00:00.000Z",
        text: "July and August archives ingested fine, about 1.2 million route segments total.",
      },
      {
        position: 3,
        from: "thread",
        at: "2026-11-19T13:15:00.000Z",
        text: "September GPX files have unclosed XML track tags that make the DOM parser blow past the 4 GB container cap.",
      },
      {
        position: 4,
        from: "thread",
        at: "2026-11-19T17:30:00.000Z",
        text: "Aborted the batch loader; needs a streaming XML parser before retrying September archives.",
      },
    ],
  },
];

export const LARGE_WORLD: HistoryWorld = {
  environmentId: "env-1",
  environmentLabel: "studio-box",
  homeThreadId: "home:1",
  homeStatus: "idle",
  messages: HOME_MESSAGES,
  children: CHILDREN,
};
