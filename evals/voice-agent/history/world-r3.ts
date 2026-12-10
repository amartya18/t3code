import type { HistoryWorld, WorldChild, WorldHomeMessage } from "./world.ts";

const KESTREL_EXPORT_REPLY = [
  "Kestrel ledger download profiling is finished. Measured column parsing across 24 billing schemas and trimmed worker heap overhead by 38 percent. Worker pods now flush every 500 records to disk and write UTF-8 headers cleanly. Full breakdown and production caps follow below.",
  "",
  "First, memory profiling on the streaming writer showed that per-record string allocation was responsible for nearly half of peak RSS during wide ledger dumps. Switching the serializer to reuse a preallocated line buffer cut garbage collection pauses from 90 ms down to 14 ms on average across all sampled customer accounts.",
  "",
  "Second, header escaping was inconsistent between European decimal locales and North American tax schedules. Both code paths now share a clean RFC 4180 quoting helper, so embedded commas, line breaks, and currency symbols round-trip cleanly when opened in Excel or Google Sheets without shifting columns.",
  "",
  "Third, compression overhead was checked on multi-megabyte downloads. Running gzip at level 4 instead of level 9 shaved 41 percent off wall-clock generation time while adding less than 3 percent to output payload volume. Downstream S3 transfers completed with zero socket resets once keep-alive pooling was enabled on the worker container.",
  "",
  "Fourth, database cursor behavior under concurrent writes was verified with snapshot isolation enabled. Long-running queries previously held read locks against the invoice line-item index for over two minutes during month-end close. Moving the download reader to the analytics replica eliminated lock contention on the primary database while keeping replication lag under 400 milliseconds.",
  "",
  "Fifth, temporary scratch artifacts in the worker pod are now cleaned up inside a finally block on client disconnect, which closes the disk-leak issue reported two weeks ago when browsers cancelled large downloads midway through streaming.",
  "",
  "Sixth, production throughput and safety caps were measured against the 2 GB worker container ceiling. For production safety, cap one-shot comma-delimited downloads at 42,000 records per output document; anything larger should split across background chunks and deliver a zipped bundle link once every shard finishes.",
  "",
  "Next step is wiring the chunked bundle option into the dashboard button next week; the streaming patch is merged and live on pre-prod.",
].join("\n");

const MINT_ARCHIVE_REPLY = [
  "Mint POS tablet storage review wrapped up across 34 cafe registers. Local scratch buffers now flush every 250 tickets to SQLite WAL segments before checksum verification so sudden power loss never leaves half-written JSON lines. Full flash profile and overnight upload caps follow below.",
  "",
  "First, disk fragmentation on older Android register tablets was slowing down end-of-day store compaction. Switching from per-order entries to hourly SQLite WAL buckets cut flash write amplification by 57 percent and dropped tablet storage warnings at high-volume downtown branches.",
  "",
  "Second, tax line-item snapshots were missing discount codes on split-tender orders when a cafe ran offline for more than forty minutes. The local serializer now captures the resolved tender breakdown directly from the register ledger before queuing it for sync.",
  "",
  "Third, TLS handshake reuse between store routers and the regional ingest endpoint was verified over metered LTE failovers. Persistent HTTP/2 sessions cut connection setup overhead by 62 percent during the 01:00 local upload window when all registers wake up together.",
  "",
  "Fourth, duplicate ticket ingestion on retries was checked against two weeks of Marina and Civic Center branch captures. Adding a composite store-id and monotonic sequence constraint on the ingest table rejected every synthetic replay cleanly with zero lock contention.",
  "",
  "Fifth, gzip level 3 compression on the JSONL stream hit the best balance between low-end tablet CPU ceilings and cellular bandwidth caps, shrinking average overnight transfers from 18 MB to 3.4 MB per store.",
  "",
  "Sixth, overnight transfer chunking was measured against store LTE timeouts and ingest worker memory ceilings. For reliable after-hours syncs, cap overnight uploads at 1,500 sales tickets per chunk; busy venues with higher daily volume should split across sequential transfers with a short jitter pause between sends.",
  "",
  "The WAL compaction patch is merged to main and ready for the next register software rollout.",
].join("\n");

const HARBOR_UPLOAD_REPLY = [
  "Harbor merchant photo ingest review is complete after profiling mobile client retries and CDN origin transfers across four regions. Streaming decoders now read in 256 KB chunks into bounded ring buffers to stop sudden heap spikes on slow cellular links. Full pipeline notes and gateway request caps follow below.",
  "",
  "First, EXIF orientation and GPS metadata stripping previously loaded the entire decoded bitmap into worker memory before re-encoding thumbnails. Switching to libvips sequential pipeline mode dropped peak worker RSS from 640 MB to 115 MB during concurrent merchant catalog imports.",
  "",
  "Second, content-type sniffing rejected valid HEIC photos coming from newer iOS builds whenever the client omitted an explicit filename extension. Updating the magic-byte detector fixed every captured merchant submission without relaxing the allowed mime-type list.",
  "",
  "Third, origin timeouts during regional S3 multipart commits were traced to overly tight 15-second idle read deadlines on the internal proxy. Raising the proxy upstream read timeout to 45 seconds cleared every transient 504 seen in the October ingest logs.",
  "",
  "Fourth, malware and malformed-header scanning was moved ahead of thumbnail generation in the worker queue so corrupt submissions fail fast in under 80 milliseconds instead of tying up CPU threads on broken frames.",
  "",
  "Fifth, signed CDN cache headers now include the normalized format and width parameters so WebP and JPEG renditions never collide at edge nodes after a merchant replaces a product photo.",
  "",
  "Sixth, gateway request ceilings were profiled against mobile timeout curves, proxy buffers, and worker concurrency budgets. For predictable latency and worker stability, cap incoming Harbor photo requests at 12 MB per call; anything larger should go through the presigned direct-to-S3 multipart path instead of the API gateway.",
  "",
  "Proxy timeout changes and the libvips patch are live on staging; gateway cap enforcement is queued behind the mobile client update.",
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
  // 1 (pos 1, 2) - 2026-11-02 (long routine)
  {
    atUser: "2026-11-02T09:00:00.000Z",
    atHome: "2026-11-02T09:04:00.000Z",
    user: "Amar: Morning. Give me the Monday rundown across the active repos.",
    home: "Morning rundown across all active repos coming off the weekend. Harbor API handled 1.3 million daily requests with p99 holding at 114 ms, zero pager alerts, and steady 4xx rates across merchant integrations; the only small item queued there is clearing legacy CORS regex rules that still reject two older admin subdomains. Cedar Kiosk firmware 2.2 is soaking on four bench units ahead of after-hours power checks, with touchscreen latency steady at 18 ms and zero display resets across 48 hours of simulated lobby cycles. Bento Billing closed October statements without manual retries, reconciling cleanly against Stripe payouts and leaving zero dead-letter webhooks in the ERP queue. Alder Fleet courier location ingest stayed flat after last Friday's partition rollover, with consumer lag under 200 ms across both regions. Mint POS has twelve pilot cafes running build 3.8.0 and is waiting on Marina branch capture logs before we kick off offline queue work. Quartz Docs search traffic climbed 9 percent last week, and I'm pulling empty-query stats tomorrow so we can prioritize doc title cleanup.",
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
  // 4 (pos 7, 8) (long routine)
  {
    atUser: "2026-11-03T16:40:00.000Z",
    atHome: "2026-11-03T16:45:00.000Z",
    user: "Amar: Pull the latest Quartz Docs search zero-result queries from last week.",
    home: "Pulled last week's Quartz Docs search analytics across 14,200 customer queries. Roughly 11 percent returned zero results, up slightly from 9.4 percent in October after the new merchant onboarding wave. The top three empty queries by volume were webhook signature rotation (412 searches), VAT invoice credit notes (338 searches), and offline terminal sync (295 searches). Digging into the index, every one of those topics already has a reference article, but the headings use internal service names like harbor-signer, ledger-adjustment, and register-outbox instead of customer-facing phrasing. Another 18 percent of empty queries came from partial API error codes where users pasted the numeric prefix without quotes and the tokenizer stripped the underscore. Before touching the ranking weights, we can cut most of the misses with a small synonym map and cleaner page titles, plus logging top click-through positions so we can verify improvement once deployed.",
  },
  // 5 (pos 9, 10) - 2026-11-04
  {
    atUser: "2026-11-04T09:30:00.000Z",
    atHome: "2026-11-04T09:36:00.000Z",
    user: "Amar: How is Kestrel nightly archive storage growing this quarter?",
    home: "Kestrel raw storage buckets grew to 4.8 TB in S3 standard tier because nobody set an expiration rule on temporary staging artifacts. Planning a lifecycle cleanup pass next week once ops signs off on the cold-tier window.",
  },
  // 6 (pos 11, 12) - 2026-11-05 (long routine)
  {
    atUser: "2026-11-05T17:15:00.000Z",
    atHome: "2026-11-05T17:20:00.000Z",
    user: "Amar: Did the Harbor CORS cleanup finish?",
    home: "Yes, [Harbor API gateway CORS cleanup](t3://thread/env-1/home-launched:harbor-cors-headers) merged PR 36 and rolled out cleanly to staging at 16:40 UTC. The thread replaced the brittle origin regex matcher with explicit suffix allowlists tied to each merchant's verified admin domain, normalized Vary headers so CloudFront stops serving cached preflight responses across origins, and added header sanitization on OPTIONS retries. Replayed 2,400 captured merchant admin preflight requests against the staging gateway and preflight 403s dropped from 47 per hour down to zero, with no measurable change in gateway CPU or p99 latency. All existing partner API keys and wildcard preview domains passed the compatibility matrix without needing client-side changes. Staging will soak overnight and ops cleared it for Friday morning production promotion if error counters stay flat.",
  },
  // 7 (pos 13, 14) - 2026-11-06  [FAR: older-settled-far — Alder Fleet courier GPS streams expiry = 90 days]
  {
    atUser: "2026-11-06T10:05:00.000Z",
    atHome: "2026-11-06T10:12:00.000Z",
    user: "Amar: Finalize the cold-storage expiry schedule for Alder Fleet courier GPS streams so finance can close the Q4 AWS line item.",
    home: "Updated the Alder Fleet S3 bucket lifecycle rules in Terraform and applied them across both us-east and us-west dispatch analytics accounts after reviewing Q3 query patterns with data engineering. Raw courier GPS location streams produce roughly 180 GB of Parquet partitions each week, and 96 percent of route replay and dispute lookups hit data from the past two weeks while compliance only requires a quarterly window. Under the finalized schedule, incoming partitions stay in Standard tier for 14 days, transition to Infrequent Access through day 45, and expire automatically after 90 days across both regions. That keeps finance's storage forecast comfortably under the Q4 AWS ceiling without affecting live dispatch dashboards or regional replication checksums. Tagged the lifecycle module with the finance cost-center metadata and confirmed dry-run rule checks in staging before applying to production.",
  },
  // 8 (pos 15, 16) (long routine)
  {
    atUser: "2026-11-06T16:50:00.000Z",
    atHome: "2026-11-06T16:58:00.000Z",
    user: "Amar: Give me a full Friday wrap-up before I head out.",
    home: "Friday wrap-up across all repos. Harbor API stayed green all week after PR 36 cleaned up gateway CORS headers and cut preflight errors from merchant admin portals; the only open item there is scheduling a deeper look at catalog photo latency once mobile ships its new picker. Cedar Kiosk bench units hit an unexpected after-hours power drop on firmware 2.2, losing nearly 40 percent charge between midnight and six in the morning even with the lobby display off, so I opened a dedicated investigation thread to profile sleep states over the weekend. Alder Fleet storage lifecycle rules are now live in Terraform and verified in staging without touching live courier feeds. On Bento Billing, finance confirmed October reconciliation matched Stripe payouts to the cent, and the engineering team is holding schema work until we check table locks. Linden web got a minor dependency bump for React Router and passed all visual diffs cleanly. Quartz Docs has a draft list of WCAG compliance gaps from our internal keyboard walkthrough, and we are waiting on an outside agency estimate before committing to a remediation sprint. Nothing is paging and no deploy is queued for the weekend.",
  },
  // 9 (pos 17, 18) - 2026-11-07
  {
    atUser: "2026-11-07T11:20:00.000Z",
    atHome: "2026-11-07T11:25:00.000Z",
    user: "Amar: Any early clue on the Cedar Kiosk after-hours power drop?",
    home: "The investigation thread pulled power traces from two bench units. Screen backlight and cellular modem standby look normal so far; they are profiling kernel sleep blockers next.",
  },
  // 10 (pos 19, 20) - 2026-11-08
  {
    atUser: "2026-11-08T09:10:00.000Z",
    atHome: "2026-11-08T09:15:00.000Z",
    user: "Amar: Did the Linden staging deploy pick up the new onboarding copy?",
    home: "Yep, Linden staging build 141 is live with the updated onboarding copy and the shortened legal footer.",
  },
  // 11 (pos 21, 22) (long routine)
  {
    atUser: "2026-11-08T13:30:00.000Z",
    atHome: "2026-11-08T13:35:00.000Z",
    user: "Amar: Check Mint POS Marina branch sync lag from lunch rush.",
    home: "Pulled the telemetry timeline from Mint POS Marina branch covering the 11:30 to 13:15 lunch peak. Register 2 hit two brief Wi-Fi dropouts when the back-office mesh AP switched channels, first for 19 seconds at 12:08 and again for 28 seconds at 12:41. During those gaps the register buffered 14 customer orders locally and replayed them cleanly once signal returned, with peak sync lag hitting 42 seconds and zero duplicate charges on the settlement ledger. Register 1 stayed on Ethernet the whole shift and averaged 180 ms round-trip to the store backend. Local SQLite write times stayed under 6 ms even during the burst, though the Marina tablets are creeping toward 74 percent flash usage from older uncompacted order logs. I saved the Marina capture logs for the upcoming offline sync work so we have real lunch-rush reconnect traces to replay against.",
  },
  // 12 (pos 23, 24)
  {
    atUser: "2026-11-08T16:15:00.000Z",
    atHome: "2026-11-08T16:20:00.000Z",
    user: "Amar: Start looking into Harbor merchant photo ingest timeouts on slow cellular links.",
    home: "Opened a thread to review Harbor merchant photo ingest across mobile clients and S3 origin proxies, including worker heap profiles and safe per-request gateway ceilings.",
  },
  // 13 (pos 25, 26) - 2026-11-08  [FAR: deep-in-thread-far — Cedar Kiosk after-hours standby power draw]
  {
    atUser: "2026-11-08T18:35:00.000Z",
    atHome: "2026-11-08T18:40:00.000Z",
    user: "Amar: How did the Cedar Kiosk standby power draw thread wrap up?",
    home: "Cedar Kiosk bench soak finished strong after two full dark-hours cycles on both enclosure units. Thermal sensors inside the sealed lobby chassis stayed under 52 C during afternoon load, touchscreen responsiveness held flat, and network failover between venue Wi-Fi and cellular SIM switched cleanly in under four seconds. On the idle charge drop we saw Friday, [Cedar Kiosk after-hours standby power draw](t3://thread/env-1/home-launched:cedar-power-39) merged PR 39 and verified that midnight-to-morning depletion fell from 40 percent down to 3 percent on the lobby units. Full diagnostic notes, ruled-out hardware checks, and kernel power traces are documented inside that thread. Next step for Cedar hardware is tagging firmware 2.3 for the full 24-hour thermal soak in the sealed enclosure and clearing final factory QA sign-off on the Shenzhen mounting kits.",
  },
  // 14 (pos 27, 28) - 2026-11-09
  {
    atUser: "2026-11-09T09:15:00.000Z",
    atHome: "2026-11-09T09:20:00.000Z",
    user: "Amar: Check if Alder Fleet courier GPS partitions rolled over cleanly under the new bucket rules.",
    home: "Verified the Sunday rollover on Alder Fleet courier GPS partitions: 14-day snapshots transitioned to Infrequent Access as expected and cross-region checksums matched cleanly.",
  },
  // 15 (pos 29, 30)
  {
    atUser: "2026-11-09T14:40:00.000Z",
    atHome: "2026-11-09T14:46:00.000Z",
    user: "Amar: Any rough ballpark yet on the Alder Fleet depot BLE tag rollout?",
    home: "Ops is still counting dock doors across the three regional depots, so we do not have a final supplier quote for the Alder Fleet BLE tag rollout yet. They expect final door counts by late November.",
  },
  // 16 (pos 31, 32) - 2026-11-10 (long routine)
  {
    atUser: "2026-11-10T10:00:00.000Z",
    atHome: "2026-11-10T10:06:00.000Z",
    user: "Amar: Did Pine Auth pass the quarterly token expiry review?",
    home: "Pine Auth passed the quarterly token lifecycle review across Harbor, Bento, and Mint service clients with only one minor follow-up item. Short-lived access tokens are all enforcing the 15-minute expiry window cleanly, audience claims match per-service scopes, and revocation lists propagate to Envoy edge verifiers within 900 ms. The single carry-over note is that refresh tokens issued to legacy iOS and Android builds from Q1 still carry a 60-day TTL instead of the 30-day standard; roughly 420 active devices sit on those older sessions. Rather than forcing an abrupt sign-out mid-week, we scheduled a quiet TTL tightening to ride along with next month's RS256 signing key rotation so active devices renew seamlessly with 30-day tokens. Also confirmed JWKS cache headers respect the 5-minute refresh ceiling across every downstream verifier.",
  },
  // 17 (pos 33, 34) - 2026-11-10  [FAR DECOY for superseded: December 14th, matches query words best, 800-2000 chars]
  {
    atUser: "2026-11-10T13:55:00.000Z",
    atHome: "2026-11-10T14:00:00.000Z",
    user: "Amar: What's our target Cedar Kiosk public launch date right now?",
    home: "Reviewed the full Cedar Kiosk readiness tracker with field ops, firmware, and venue coordinators this morning. Enclosure thermal validation is on schedule, cellular SIM provisioning cleared carrier activation for all twelve lobby sites, and support runbooks for venue managers are in final copy edit. Based on the current Shenzhen freight manifest and installer calendar, the Cedar Kiosk public launch date is set for December 14th. Every public launch milestone for the Cedar Kiosk rollout — firmware sign-off, lobby mounting kits, venue network checks, and on-site installer scheduling — is tracking cleanly to December 14th with four days of buffer built into customs clearance. Hardware ops will re-verify air cargo booking once factory QA wraps later this month, and I will flag you immediately if any vendor delivery slips the public launch window.",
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
    user: "Amar: What's the status on the Quartz Docs WCAG compliance vendor bids?",
    home: "Two agencies replied with scoping questions on Quartz Docs WCAG 2.2 compliance: mostly around interactive API playgrounds and high-contrast syntax themes. Expecting written proposals by Friday.",
  },
  // 20 (pos 39, 40) - 2026-11-11  [FAR: deep-in-reply-far — Harbor merchant photo ingest review]
  {
    atUser: "2026-11-11T17:25:00.000Z",
    atHome: "2026-11-11T17:30:00.000Z",
    user: "Amar: Did the Harbor merchant photo ingest review finish?",
    home: "Harbor API gateway metrics look much healthier after yesterday's proxy adjustments — upstream 504s during catalog syncs fell sharply and worker pods stayed well below their memory alerts across afternoon peak traffic. On the deep dive you kicked off Sunday, [Harbor merchant photo ingest review](t3://thread/env-1/home-launched:harbor-media-41) wrapped up this afternoon and posted the full worker memory profile, EXIF decoding fixes, CDN cache header updates, and gateway request ceiling guidance in that thread. Both the libvips sequential pipeline patch and the 45-second upstream proxy read timeout are already deployed on staging and soaking cleanly against merchant catalog replays. The remaining follow-up is coordinating gateway ceiling enforcement with the mobile catalog picker release so oversized photos switch cleanly to presigned multipart S3 transfers.",
  },
  // 21 (pos 41, 42) - 2026-11-12
  {
    atUser: "2026-11-12T09:40:00.000Z",
    atHome: "2026-11-12T09:45:00.000Z",
    user: "Amar: Rotate the Kestrel staging runner SSH deploy key before the old one expires.",
    home: "Rotated the Kestrel staging runner deploy key, updated the CI secret, and verified a dry-run deploy artifact push succeeded cleanly.",
  },
  // 22 (pos 43, 44) (long routine)
  {
    atUser: "2026-11-12T15:05:00.000Z",
    atHome: "2026-11-12T15:11:00.000Z",
    user: "Amar: Any regressions from the Harbor staging proxy timeout bump?",
    home: "Checked the last 24 hours of Harbor staging gateway and worker telemetry following the 45-second upstream proxy read timeout rollout. Zero regressions across normal JSON API routes: p50 stayed at 24 ms, p95 held at 89 ms, and open connection counts on the upstream pool peaked at 31 percent of capacity even during a synthetic merchant catalog burst. Upstream 504s on slow cellular photo transfers dropped from 19 per day down to zero. Memory usage on the worker nodes stayed flat around 140 MB per pod thanks to the libvips sequential mode change, compared to 640 MB spikes before. Envoy circuit breakers did not trip once, and health probes returned 200 throughout the soak window. Also checked S3 multipart abort metrics — zero orphaned uploads sat open past the 60-second window, and regional transfer retries dropped by half on slow LTE connections. Ops is comfortable promoting both proxy and worker changes to production in tomorrow's maintenance window.",
  },
  // 23 (pos 45, 46) - 2026-11-13
  {
    atUser: "2026-11-13T10:15:00.000Z",
    atHome: "2026-11-13T10:21:00.000Z",
    user: "Amar: Kick off that Kestrel S3 lifecycle cleanup we talked about.",
    home: "Started a thread to add S3 lifecycle rules for Kestrel staging and expired temporary bundles so old artifacts stop piling up in standard storage.",
  },
  // 24 (pos 47, 48) (long routine)
  {
    atUser: "2026-11-13T16:00:00.000Z",
    atHome: "2026-11-13T16:08:00.000Z",
    user: "Amar: Summarize this week's on-call incidents before the weekend.",
    home: "On-call digest for the week of November 9th. We had three low-severity pages and zero customer-facing downtime. First, Tuesday morning a single Bento Billing statement worker pod hit its memory ceiling while rendering a 140-page enterprise annual summary; Kubernetes restarted the pod in nine seconds and the retry succeeded, though we flagged glyph and buffer cleanup for a closer look later this month. Second, Wednesday afternoon Mint POS Civic Center lost primary fiber for twenty minutes and failed over to LTE cleanly; all 68 orders synced once broadband returned, confirming our local SQLite outbox direction. Third, Thursday night Harbor API saw a brief spike in 429s from an unthrottled partner sandbox script; ops contacted the partner and their engineers backed off the loop within thirty minutes. Overall pager noise is down 40 percent compared to October.",
  },
  // 25 (pos 49, 50) - 2026-11-14
  {
    atUser: "2026-11-14T11:00:00.000Z",
    atHome: "2026-11-14T11:05:00.000Z",
    user: "Amar: Check if Cedar Kiosk firmware 2.3 passed thermal soak in the lobby enclosure.",
    home: "Firmware 2.3 ran 24 hours inside the sealed lobby enclosure with CPU temps peaking at 54 C and after-hours charge loss down to 3 percent after PR 39.",
  },
  // 26 (pos 51, 52) - 2026-11-15  [FAR: older-home-far — Quartz Docs WCAG 2.2 engagement = $14,800]
  {
    atUser: "2026-11-15T10:25:00.000Z",
    atHome: "2026-11-15T10:32:00.000Z",
    user: "Amar: Send over the final agency numbers for the Quartz Docs WCAG 2.2 compliance engagement.",
    home: "Reviewed both vendor proposals for the Quartz Docs WCAG 2.2 AA compliance pass and went with Northstar Digital after they clarified coverage for the interactive API playgrounds, dark and high-contrast syntax themes, and keyboard focus traps across all 140 help pages. The signed statement of work totals $14,800 overall, broken down as $8,600 for the full WCAG 2.2 AA review across help articles and live sandboxes, $3,900 for NVDA, VoiceOver, and keyboard-only verification, and $2,300 for the post-fix sign-off report once our frontend team closes the findings. Finance approved the vendor onboarding packet this morning and ops is provisioning read-only staging credentials so Northstar can begin next week, with the first written batch of findings due in early December. Frontend leads also confirmed they have two sprint days reserved in mid-December to address any high-priority focus-order or contrast defects before Northstar runs its final re-verification pass.",
  },
  // 27 (pos 53, 54)
  {
    atUser: "2026-11-15T14:25:00.000Z",
    atHome: "2026-11-15T14:30:00.000Z",
    user: "Amar: How did the Kestrel S3 lifecycle thread finish up?",
    home: "Done: [Kestrel S3 archive lifecycle rules](t3://thread/env-1/home-launched:kestrel-s3-lifecycle) applied the Terraform rules and trimmed 1.9 TB of expired staging bundles on the first sweep.",
  },
  // 28 (pos 55, 56) - 2026-11-16 (long routine)
  {
    atUser: "2026-11-16T09:10:00.000Z",
    atHome: "2026-11-16T09:16:00.000Z",
    user: "Amar: Check Mint POS register disk alerts from the weekend.",
    home: "Checked the Mint POS store telemetry dashboard after three downtown cafe registers crossed the 80 percent local flash warning threshold over the weekend. Marina register 2 hit 84 percent, Civic Center register 1 hit 82 percent, and Embarcadero register 3 reached 81 percent. Pulling a quick directory breakdown over SSH showed that per-order JSON logs are not being compacted after end-of-day upload, leaving tens of thousands of tiny 2 KB entries fragmenting ext4 blocks on the older Android tablets. None of the stores are close to halting sales — each tablet still has roughly 2.8 GB free — and manual pruning cleared 600 MB on Marina register 2 before Monday opening. Rather than papering over it with cron cleanups, I'm putting a full tablet storage review on the schedule for later this month to move to SQLite WAL compaction and tune overnight upload chunking.",
  },
  // 29 (pos 57, 58)
  {
    atUser: "2026-11-16T15:30:00.000Z",
    atHome: "2026-11-16T15:36:00.000Z",
    user: "Amar: Did Harbor API staging pick up the Go 1.24 runtime bump?",
    home: "Yes, Harbor staging is running Go 1.24.1 on build 168. Heap allocations dropped about 6 percent on JSON marshaling profiles with no behavioral changes.",
  },
  // 30 (pos 59, 60) - 2026-11-17 (long routine)
  {
    atUser: "2026-11-17T09:45:00.000Z",
    atHome: "2026-11-17T09:50:00.000Z",
    user: "Amar: Check why the Alder Fleet courier ETA map looked jumpy yesterday.",
    home:
      "Pulled 300 downtown courier trip logs from Alder Fleet covering yesterday's afternoon rush and traced the jumpy ETAs to raw GPS multipath reflections inside the Market Street and Embarcadero underpasses. Whenever a courier's handset drops satellite lock for ten seconds and reconnects with a 75-meter accuracy radius, the dispatch speed estimator treats the sudden position jump as a real velocity spike and recalculates arrival time by up to four minutes before snapping back on the next ping. Customer support logged eleven " +
      '"courier teleported"' +
      " tickets over the last week, all clustered on downtown routes. The fix is straightforward: gate velocity updates when reported horizontal accuracy exceeds 40 meters and dampen heading deltas inside a tuned Kalman filter. I can spin up a dedicated thread to implement the filter weights and replay yesterday's captured trips.",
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
    user: "Amar: Any update on the Quartz Docs WCAG compliance kickoff?",
    home: "Northstar Digital received staging credentials and started checking the API playground keyboard traps. First batch of findings is due early December.",
  },
  // 34 (pos 67, 68) - 2026-11-19 (long routine)
  {
    atUser: "2026-11-19T11:10:00.000Z",
    atHome: "2026-11-19T11:16:00.000Z",
    user: "Amar: Check on the Bento Billing tax rounding fix for EU accounts.",
    home: "Merged PR 45 for half-even VAT rounding on multi-currency credit notes in Bento Billing and deployed it to production this morning after finance signed off on all twelve accounting examples from the Dublin and Munich subsidiaries. Previously, line-item tax subtotals rounded half-up before summing, which created 1-cent discrepancies against local ERP ledgers whenever a merchant issued partial refunds across mixed 19 percent and 7 percent VAT brackets. The updated calculator preserves sub-cent precision through line aggregation, applies banker's rounding at the tax-bucket boundary, and records the exact rounding adjustment on the credit note ledger row so auditors can trace every cent. Replayed the last three months of EU credit notes in shadow mode and every single discrepancy disappeared with zero latency impact on the settlement pipeline.",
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
  // 37 (pos 73, 74) (long routine)
  {
    atUser: "2026-11-20T15:50:00.000Z",
    atHome: "2026-11-20T15:58:00.000Z",
    user: "Amar: Give me the Friday engineering digest.",
    home: "Friday engineering digest for November 20th. Bento Billing shipped PR 45 for EU VAT rounding and finished scoping the upcoming schema migration, though ops still needs to schedule the foreign-key backfill window before any alter script runs. Alder Fleet aborted its one-off GPX archive backfill due to corrupt legacy files, while the live courier ETA smoothing thread is making good headway on tunnel drift. Cedar Kiosk lobby enclosure kits cleared factory QA in Shenzhen and are booking air freight; the installation team still needs final lobby power drop quotes before finalizing venue trial pricing. Pine Auth finished reviewing legacy mobile refresh token TTLs and is ready to fold them into the upcoming signing key rotation. Linden mobile onboarding form validation has a few rough edges on international postal codes, so I queued a short cleanup thread for next week. Kestrel storage bills dropped roughly 35 percent after the S3 lifecycle sweep.",
  },
  // 38 (pos 75, 76) - 2026-11-21
  {
    atUser: "2026-11-21T16:50:00.000Z",
    atHome: "2026-11-21T16:55:00.000Z",
    user: "Amar: Did the Alder Fleet ETA smoothing patch land?",
    home: "Yes, [Alder Fleet courier ETA smoothing](t3://thread/env-1/home-launched:alder-route-eta) merged PR 47 and cut downtown tunnel ETA jitter from four minutes down to under 35 seconds.",
  },
  // 39 (pos 77, 78) - 2026-11-22 (long routine)
  {
    atUser: "2026-11-22T10:30:00.000Z",
    atHome: "2026-11-22T10:35:00.000Z",
    user: "Amar: Check if the Mint POS weekend software push reached all 12 pilot cafes.",
    home: "All 12 Mint POS cafes updated cleanly overnight to register build 3.8.2 during the 03:00 local maintenance window. Checked the rollout dashboard this morning: every terminal verified its SHA-256 package signature on the first pull, rebooted within 45 seconds, and reconnected to the regional sync broker before opening shifts began. Zero failed checksums, zero rollbacks, and morning opening shifts at Marina, Civic Center, Mission, and Embarcadero started on time without support calls. Build 3.8.2 brings the tighter barcode scanner debounce timing and fixes the cash-drawer timeout retry loop that briefly froze two registers last week. Store telemetry shows average checkout commit latency at 140 ms across the first four hours of Sunday traffic. Only follow-up is pinning down the Prometheus collector endpoint once ops clears the private subnet firewall range next week.",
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
    home: "The Mint POS store collector was binding an ephemeral high socket that collided after every container restart. I'll pin a dedicated Prometheus scrape endpoint once ops approves the private subnet range.",
  },
  // 42 (pos 83, 84) - 2026-11-24
  {
    atUser: "2026-11-24T10:15:00.000Z",
    atHome: "2026-11-24T10:21:00.000Z",
    user: "Amar: Did Kestrel hit any issues on the Monday batch download?",
    home: "Monday ledger dumps finished cleanly, though two wide enterprise ledgers spiked worker RSS past 1.6 GB. Worth scheduling a dedicated Kestrel download memory profiling pass soon.",
  },
  // 43 (pos 85, 86) (long routine)
  {
    atUser: "2026-11-24T16:30:00.000Z",
    atHome: "2026-11-24T16:36:00.000Z",
    user: "Amar: Clean up the Harbor staging metrics dashboard when you have a moment.",
    home: "Cleaned up the Harbor staging Grafana panels and trimmed noisy Prometheus series across the gateway namespace. Dropped four deprecated latency histograms left over from the legacy reverse proxy, renamed the p95 and p99 alert rules to match current route prefixes, and removed high-cardinality merchant-id labels from debug spans that were driving over 60 percent of TSDB churn. Prometheus disk usage on the staging collector dropped by 22 percent within two compaction cycles, and dashboard load time fell from 4.8 seconds to under 900 ms. Also consolidated the Envoy upstream pool saturation and S3 multipart error panels onto the main overview row so on-call can spot origin stalls without flipping tabs. Exported the updated dashboard JSON back into the infra repo so production stays in sync on the next Terraform apply.",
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
    home: "Opened a dedicated thread for Mint POS offline sync so we can tune register replay backoff and verify duplicate charge prevention when cafe Wi-Fi drops during lunch rush. Hardware teams sent over three capture logs from the Marina branch to guide the replay logic.",
  },
  // 46 (pos 91, 92)
  {
    atUser: "2026-11-25T13:45:00.000Z",
    atHome: "2026-11-25T13:51:00.000Z",
    user: "Amar: A Japanese enterprise customer reported blank vendor names on their Bento Billing statement.",
    home: "Reproduced the blank glyphs on staging for non-Latin vendor names. Opened a thread to trace the Bento Billing statement rendering pipeline and check CDN caching, worker timeouts, and container image layers.",
  },
  // 47 (pos 93, 94) (long routine)
  {
    atUser: "2026-11-25T17:10:00.000Z",
    atHome: "2026-11-25T17:15:00.000Z",
    user: "Amar: Check if the Pine Auth staging load generator left any stale OAuth clients behind.",
    home: "Audited the Pine Auth staging Postgres database after yesterday's load-generator run and found 14 synthetic OAuth client registrations that never cleaned up when the load-gen script exited early on a rate-limit error. Those orphaned clients still had active refresh-token indexes and 118,000 expired session rows bloating the token lookup table, which had nudged p95 introspection latency up from 9 ms to 27 ms over the last twelve hours. Swept all 14 synthetic client records, vacuumed the session index, and confirmed token introspection latency dropped right back to 9 ms across staging Harbor and Bento verifiers. Also added a 24-hour TTL cleanup job on staging OAuth registrations tagged with the loadgen prefix so future runs cannot leave junk behind. Verified the cleanup script against a dry-run query on staging — it only targets records carrying the synthetic tag and leaves developer sandbox credentials untouched.",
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
  // 50 (pos 99, 100) - 2026-11-27  [DECOY for recent-enough: 615 October invoices, 800-2000 chars]
  {
    atUser: "2026-11-27T09:15:00.000Z",
    atHome: "2026-11-27T09:22:00.000Z",
    user: "Amar: Check October's Bento Billing invoice totals and the Mint POS cafe rollout schedule.",
    home: "Pulled the accounting archive for Bento Billing and checked the regional operations calendar for Mint POS this morning. On the billing side, finance finished closing out the October reconciliation workbook with zero adjustment tickets and confirmed all ERP ledger syncs matched Stripe payouts down to the cent. For reference, October's Bento Billing invoice job exported 615 invoices with zero formatting issues and averaged 420 ms per rendered document across the worker pool. On Mint POS, the regional ops manager confirmed 18 cafe locations are lined up for the offline sync rollout starting the second week of December, staged six stores per night so on-call only watches a small cohort per shift. Hardware teams also finished verifying backup LTE routers at the six Mission and Civic Center stores ahead of the first cohort.",
  },
  // 51 (pos 101, 102)
  {
    atUser: "2026-11-27T13:05:00.000Z",
    atHome: "2026-11-27T13:11:00.000Z",
    user: "Amar: Check Harbor API partner webhook retry queue depth.",
    home: "Harbor webhook retry queue is sitting at 12 pending deliveries, all for one partner endpoint undergoing scheduled maintenance. Normal traffic is clearing in under 200 ms.",
  },
  // 52 (pos 103, 104) (long routine)
  {
    atUser: "2026-11-27T17:30:00.000Z",
    atHome: "2026-11-27T17:38:00.000Z",
    user: "Amar: Friday summary across the teams?",
    home: "Friday summary for November 27th. Bento Billing is busy on two fronts: the blank invoice glyph investigation is close to a fix after reproducing empty vendor names on Japanese accounts, and the first checkout retry pass hit a dead end under replay load so we are switching to raw gateway capture next. Mint POS offline sync is progressing nicely against Marina branch logs, and we also got private subnet firewall sign-off from ops to pin down the Mint POS collector Prometheus endpoint over the weekend. Alder Fleet warehouse ops finished counting dock doors across all three depots and forwarded the BLE tag bill of materials to the supplier for a final quote. Quartz Docs finished scoping its search synonym improvements to bring down zero-result queries. Cedar Kiosk brackets are in transit; we will keep an eye on customs early next week. Everything in production is quiet heading into the weekend.",
  },
  // 53 (pos 105, 106) - 2026-11-28 (long routine)
  {
    atUser: "2026-11-28T09:00:00.000Z",
    atHome: "2026-11-28T09:05:00.000Z",
    user: "Amar: Check if the Kestrel nightly backup verification passed.",
    home: "Kestrel automated restore verification passed cleanly at 04:12 UTC on the isolated staging database host. The restore job pulled the encrypted 38 GB logical dump from us-west, unpacked and replayed WAL segments through 03:55 UTC in 3 minutes 18 seconds, and verified row counts across all 19 ledger and billing tables matched primary exactly. Foreign-key integrity checks and checksum hashes on the top fifty enterprise customer ledgers came back green with zero drift. Staging disk headroom stayed healthy at 64 percent free throughout the restore window, and the ephemeral restore volume was scrubbed and detached automatically at 04:24 UTC. Also confirmed encryption key rotation on the backup bucket did not break older point-in-time recovery snapshots from earlier this month. Next scheduled restore drill will target the analytics replica snapshot so we have end-to-end timing for both primary and read-only recovery paths.",
  },
  // 54 (pos 107, 108)
  {
    atUser: "2026-11-28T11:30:00.000Z",
    atHome: "2026-11-28T11:36:00.000Z",
    user: "Amar: Start the Mint POS tablet storage review so downtown registers stop filling up.",
    home: "Opened a thread to review Mint POS tablet flash usage, SQLite WAL compaction, and safe overnight upload chunking over LTE failover links.",
  },
  // 55 (pos 109, 110) - 2026-11-28  [MID: older-settled-mid — Mint POS Prometheus collector socket = 9410]
  {
    atUser: "2026-11-28T13:20:00.000Z",
    atHome: "2026-11-28T13:26:00.000Z",
    user: "Amar: Pin the Prometheus scrape endpoint for the Mint POS store collector now that ops approved the private subnet range.",
    home: "Finished configuring the Mint POS store telemetry collector across the regional cafe VPN gateway after ops opened the private subnet firewall rules this morning. Previously the collector grabbed a random high socket on every container restart, which broke Grafana dashboards and triggered stale-scrape alerts whenever a store router bounced overnight. I pinned the Mint POS Prometheus scrape listener to 9410 in the container compose manifest, updated the regional scrape targets, and bound the private security group rule strictly to 9410 so restarts never collide with adjacent services. Cycled the collector twice on staging and verified Prometheus picked up fresh cafe sync histograms within fifteen seconds each time with zero dropped samples. Updated the store-router provisioning playbook and Ansible inventory templates as well, so the next twelve cafe deployments inherit the same collector binding automatically without manual firewall edits.",
  },
  // 56 (pos 111, 112)
  {
    atUser: "2026-11-28T14:40:00.000Z",
    atHome: "2026-11-28T14:45:00.000Z",
    user: "Amar: Did Quartz Docs deploy the new sidebar table of contents?",
    home: "Yep, Quartz Docs build 88 rolled out the sticky table of contents with zero layout shift on mobile.",
  },
  // 57 (pos 113, 114) (long routine)
  {
    atUser: "2026-11-28T15:10:00.000Z",
    atHome: "2026-11-28T15:15:00.000Z",
    user: "Amar: Check Alder Fleet cold-chain sensor battery levels.",
    home: "Pulled the weekend health summary from all 46 active Alder Fleet cold-chain trailer probes across the North, Harborview, and Eastside hubs. Every deployed trailer sensor is reporting above 72 percent remaining charge, with fleet average sitting at 86 percent and zero missed temperature heartbeats over the past 72 hours. Probe calibration drift across refrigerated dairy and produce trailers stayed within 0.2 C of the reference handheld thermometer checks logged by depot leads. Two older spare probes sitting on the Eastside bench dipped below 35 percent during shelf storage and are already tagged for lithium cell swaps next Tuesday before the holiday delivery surge. Gateway signal strength inside the insulated trailer boxes held steady across all three depots with zero alert escalations. Dispatch ops also confirmed the new low-charge Slack alert fires at 40 percent so depot techs get two weeks of lead time before any trailer probe drops offline mid-route.",
  },
  // 58 (pos 115, 116)
  {
    atUser: "2026-11-28T15:25:00.000Z",
    atHome: "2026-11-28T15:30:00.000Z",
    user: "Amar: Check if Pine Auth needs any downtime for next week's signing key rotation.",
    home: "Zero downtime needed: JWKS will publish both the current and next RSA keys for 48 hours before cutting over token issuance.",
  },
  // 59 (pos 117, 118) - 2026-11-28  [MID: deep-in-thread-mid — Bento Billing blank invoice glyphs]
  {
    atUser: "2026-11-28T15:45:00.000Z",
    atHome: "2026-11-28T15:50:00.000Z",
    user: "Amar: Did the Bento Billing blank invoice glyphs thread wrap up?",
    home: "Bento Billing staging is green ahead of next week's December close, and enterprise account managers confirmed the re-generated Japanese and Korean customer statements look crisp on both desktop viewers and mobile previews. On the rendering investigation we kicked off Wednesday, [Bento Billing blank invoice glyphs](t3://thread/env-1/home-launched:bento-glyphs-51) merged PR 51 this afternoon and verified multi-script vendor names, accented European addresses, and currency symbols across all staging templates. Full diagnostic notes, ruled-out CDN and timeout checks, and container image details are captured inside that thread. Ops queued the rebuilt worker image for Monday morning production rollout well ahead of the month-end billing run. Finance also re-checked the affected Japanese enterprise account from Wednesday and confirmed the regenerated statement matches their tax registry formatting cleanly with zero clipped columns or fallback boxes.",
  },
  // 60 (pos 119, 120) - 2026-11-29
  {
    atUser: "2026-11-29T10:00:00.000Z",
    atHome: "2026-11-29T10:06:00.000Z",
    user: "Amar: Check Linden web staging error rate after the weekend.",
    home: "Linden staging logged zero unhandled exceptions over the weekend; Sentry shows only two expected cancelled-request warnings from mobile Safari.",
  },
  // 61 (pos 121, 122) (long routine)
  {
    atUser: "2026-11-29T14:20:00.000Z",
    atHome: "2026-11-29T14:26:00.000Z",
    user: "Amar: Kick off the Quartz Docs search synonym pass we noted earlier.",
    home: "Opened [Quartz Docs search ranking tweaks](t3://thread/env-1/home-launched:quartz-search-synonyms) to wire up customer-facing synonym rules and clean up the tokenization quirks we spotted earlier this month. The thread is mapping the top 42 empty customer search phrases — including webhook signature rotation, VAT credit notes, signing key rotation, and offline register queue — directly to their canonical reference titles without changing URL slugs or breaking existing bookmarks. It will also preserve underscore-separated API error prefixes during indexing so merchants pasting raw gateway errors land straight on the troubleshooting guide. Once the synonym dictionary builds cleanly, the thread will replay last month's search logs to verify top-3 clickthrough improves before opening PR 54 for staging review.",
  },
  // 62 (pos 123, 124) - 2026-11-29  [MID DECOY: near-duplicate v1 abandoned -> v2 opened, 800-2000 chars]
  {
    atUser: "2026-11-29T17:00:00.000Z",
    atHome: "2026-11-29T17:08:00.000Z",
    user: "Amar: How did the first checkout retry branch turn out?",
    home: "Reviewed the replay results from the initial Bento Billing gateway investigation and decided to close out that branch cleanly rather than layering more workarounds on top of a flawed theory. We abandoned the first Checkout retry fix thread after the pool keep-alive patch still failed under 02:00 UTC settlement bursts and broke transaction cleanup on concurrent retries — the stale database connection pool hypothesis did not hold up under real replay load. I opened a fresh follow-up thread, Checkout retry fix v2, to capture raw HTTP responses directly from the payment gateway during the overnight settlement window and trace the actual failure mode before shipping a clean patch. Staging checkout traffic is back on the unmodified worker image with zero customer impact while v2 collects traces.",
  },
  // 63 (pos 125, 126) - 2026-11-30
  {
    atUser: "2026-11-30T10:15:00.000Z",
    atHome: "2026-11-30T10:21:00.000Z",
    user: "Amar: Check if the Kestrel runner host has enough disk headroom for December exports.",
    home: "Runner host has 142 GB free on the NVMe scratch volume after clearing old Docker layers; plenty of headroom for month-end.",
  },
  // 64 (pos 127, 128) - 2026-11-30  [MID: deep-in-reply-mid — Mint POS tablet storage review]
  {
    atUser: "2026-11-30T16:15:00.000Z",
    atHome: "2026-11-30T16:20:00.000Z",
    user: "Amar: Status on the Mint POS tablet storage review?",
    home: "Downtown Mint POS cafes stayed clear of flash warnings over the weekend after last week's manual cleanup, and ops is ready to fold the permanent storage improvements into the next register software image. On the full profiling effort, [Mint POS tablet storage review](t3://thread/env-1/home-launched:mint-storage-52) wrapped up this afternoon and posted the complete tablet storage breakdown, SQLite WAL compaction numbers, LTE compression profiles, and overnight upload chunk guidance inside that thread. The WAL compaction patch is already merged to main and cut flash write amplification by 57 percent on Marina and Civic Center hardware. Store ops just needs to review the overnight upload chunk cap before rolling out to the busier downtown branches. In the meantime, Marina and Civic Center register flash usage has already leveled off around 58 percent after clearing the old fragmented per-order folders and switching staging tablets to hourly SQLite WAL segments.",
  },
  // 65 (pos 129, 130) - 2026-12-01
  {
    atUser: "2026-12-01T09:15:00.000Z",
    atHome: "2026-12-01T09:21:00.000Z",
    user: "Amar: Morning. Anything blocking December billing close?",
    home: "Nothing blocking Bento Billing close. PR 51 is in production with clean multi-script customer statements, and the prior-month statement batch is scheduled for the morning of December 9th once final metered usage settles.",
  },
  // 66 (pos 131, 132) - 2026-12-02 (long routine)
  {
    atUser: "2026-12-02T11:05:00.000Z",
    atHome: "2026-12-02T11:11:00.000Z",
    user: "Amar: Start the Pine Auth signing key rotation thread.",
    home: "Started [Pine Auth signing key rotation](t3://thread/env-1/home-launched:pine-oauth-rotation) to run the zero-downtime RS256 rollover and fold in the 30-day refresh token TTL cleanup for legacy mobile builds. The thread will first publish key kid-2026-12 alongside the active signing key in JWKS and confirm Harbor, Bento, and Mint token verifiers pick up both keys within five minutes. After verifying zero signature validation errors across staging and production traffic, it will cut over new token issuance to kid-2026-12 while keeping the previous public key published for a full 48-hour overlap window. Once every legacy access token ages out cleanly, the thread will retire the old key and update the mobile refresh token TTL config to 30 days. Alerting dashboards are pinned on the auth overview screen so we can spot any mismatched kid header or unexpected 401 spike within seconds during the cutover window.",
  },
  // 67 (pos 133, 134) - 2026-12-02  [MID: older-home-mid — Alder Fleet depot BLE tag procurement = $24,600]
  {
    atUser: "2026-12-02T15:40:00.000Z",
    atHome: "2026-12-02T15:47:00.000Z",
    user: "Amar: Put together the final supplier figures for the Alder Fleet depot BLE tag rollout.",
    home: "Warehouse ops wrapped up final dock-door counts across all three Alder Fleet regional hubs (North, Harborview, and Eastside) and received the locked supplier quote for the IP67-rated BLE dock tags, PoE gateways, and mounting kits. Delivery lead time is twelve business days from PO signature, and field ops confirmed existing depot switches have enough PoE headroom without buying extra injectors. The finalized vendor spend for the Alder Fleet depot BLE tag procurement comes to $24,600 total: $16,200 for 180 industrial BLE dock tags, $4,900 for weatherproof mounting brackets and PoE gateways, and $3,500 for factory RF calibration and depot freight across all three hubs. Everything is itemized in the procurement packet and ready for finance approval. Once signed, warehouse leads will start with Harborview's 48 dock doors first so dispatch can validate BLE read range around stacked steel pallets before outfitting North and Eastside hubs the following week.",
  },
  // 68 (pos 135, 136) - 2026-12-03
  {
    atUser: "2026-12-03T11:35:00.000Z",
    atHome: "2026-12-03T11:40:00.000Z",
    user: "Amar: Did the Quartz Docs search tweaks finish?",
    home: "Yes, [Quartz Docs search ranking tweaks](t3://thread/env-1/home-launched:quartz-search-synonyms) deployed PR 54 with the synonym map and dropped zero-result help searches from 11 percent to 3.4 percent.",
  },
  // 69 (pos 137, 138) - 2026-12-04 (long routine)
  {
    atUser: "2026-12-04T09:50:00.000Z",
    atHome: "2026-12-04T09:56:00.000Z",
    user: "Amar: Check if Harbor API p99 moved after the partner catalog import.",
    home: "Reviewed Harbor API gateway and database telemetry around this morning's 06:00 UTC partner catalog import, which ingested 48,000 updated SKU records over twenty-two minutes. Gateway p99 ticked up briefly from 108 ms to 132 ms during the heaviest five-minute upsert burst, well inside our 250 ms SLO, and settled straight back to 108 ms once the batch finished. Primary Postgres CPU peaked at 47 percent with zero lock waits on checkout endpoints, and read replica lag never crossed 160 ms. CDN origin cache invalidation cleared smoothly with zero 5xx responses and no merchant rate-limit trips. Overall the new libvips photo pipeline and proxy timeout bumps handled the concurrent thumbnail rebuilds cleanly without triggering autoscaling. Partner engineering confirmed their SKU sync finished nine minutes faster than last month's run and had zero partial-batch retries on their side.",
  },
  // 70 (pos 139, 140) - 2026-12-04  [MID DECOY for older-home-far: Quartz Docs localization quote $29,300, 800-2000 chars]
  {
    atUser: "2026-12-04T14:30:00.000Z",
    atHome: "2026-12-04T14:36:00.000Z",
    user: "Amar: Any numbers back on the Quartz Docs localization vendor quote?",
    home: "Got the written proposal back from Meridian Localization covering the French, German, and Japanese translation pass for Quartz Docs, including API reference templates, glossary management, and UI string sync with Crowdin. Their timeline runs five weeks from kickoff once our English headings settle after the search synonym update. For the full Quartz Docs localization audit and translation scope, the vendor cost came in at $29,300 total ($21,800 for translating 140 help articles and code comments, $4,500 for regional terminology glossary setup, and $3,000 for native QA review on staging). Product agreed to hold off on signing that proposal until Q1 so engineering can finish Northstar's compliance fixes first without re-translating rewritten sections. Meridian confirmed their pricing remains valid through February 15th if we kick off right after the Q1 planning cycle wraps.",
  },
  // 71 (pos 141, 142) - 2026-12-05  [MID DECOY for older-settled-far: Harbor debug trace retention 30 days, 800-2000 chars]
  {
    atUser: "2026-12-05T10:10:00.000Z",
    atHome: "2026-12-05T10:16:00.000Z",
    user: "Amar: Trim Harbor debug trace retention before Tempo storage hits its cap.",
    home: "Checked Grafana Tempo object storage for Harbor API this morning — high-volume gateway debug spans from November's partner integrations had pushed the trace bucket to 89 percent of its soft quota. Reviewed retention needs with backend leads and confirmed nobody queries raw debug traces older than a month once post-mortems close. I updated the Tempo compactor config to lock Harbor debug trace retention period at 30 days, kicked off a manual compaction sweep, and reclaimed 620 GB of object storage within forty minutes. Production compliance audit logs live in a separate immutable bucket and were untouched, and staging trace search queries are noticeably snappier now that stale block indexes are pruned. Added a Grafana alert at 75 percent bucket quota so we catch any sudden span-volume jump before object storage approaches its soft cap again.",
  },
  // 72 (pos 143, 144) - 2026-12-05 (long routine)
  {
    atUser: "2026-12-05T15:10:00.000Z",
    atHome: "2026-12-05T15:18:00.000Z",
    user: "Amar: Wrap up the week for me.",
    home: "Weekly wrap-up for December 5th. [Pine Auth signing key rotation](t3://thread/env-1/home-launched:pine-oauth-rotation) finished with zero auth failures across Harbor, Bento, and Mint services, and retired the old RSA key right on schedule. Quartz Docs search synonyms went live and cut zero-result queries by two thirds, while we parked the localization quote for Q1. Alder Fleet depot BLE tag pricing is finalized and waiting on finance PO sign-off. On Bento Billing, Checkout retry fix v2 is tracing real 429 bursts from the payment gateway and looks close to a clean patch, and ops still has the schema migration backfill queued for next week. Mint POS offline sync is finishing final replay verification on Marina branch captures. Harbor API Tempo storage is back in the green after trimming debug trace retention. Next week's big items are pinning the Kestrel pre-prod runner listener, finalizing Cedar Kiosk lobby trial totals, and closing out PR 61 on Harbor.",
  },
  // 73 (pos 145, 146) - 2026-12-07  [NEAR DECOY: wrong-thread-keyword decoy child mention (18 back), 800-2000 chars]
  {
    atUser: "2026-12-07T17:50:00.000Z",
    atHome: "2026-12-07T17:55:00.000Z",
    user: "Amar: Did Mint POS offline sync wrap up?",
    home: "Checked in on the Mint POS rollout queue and reviewed the final Marina branch replay traces ahead of next week's six-store-per-night deployment schedule. Store ops confirmed all backup LTE routers are provisioned across the first cohort, and register build 3.8.2 has had zero crash reports since Sunday's push. On the sync engineering side, [Mint POS offline sync](t3://thread/env-1/home-launched:mint-pos-sync) verified all three Marina branch capture logs with zero duplicate orders, confirmed monotonic sequence numbers prevent double-charges on Wi-Fi reconnects, and merged PR 57 with register throttling caps in place. The thread notes also document the terminal gateway rate limit configured for offline burst replays so store sync backends stay smooth when cafes come back online. Next step is monitoring the first six-store rollout cohort Tuesday night and confirming lunch-rush sync lag stays under ten seconds across every participating cafe.",
  },
  // 74 (pos 147, 148) - 2026-12-08  [NEAR: older-settled — Kestrel pre-prod listener = 4720 (16 back)]
  {
    atUser: "2026-12-08T09:05:00.000Z",
    atHome: "2026-12-08T09:10:00.000Z",
    user: "Amar: Pin down the Kestrel pre-prod listener on the shared runner box so it stops colliding with local gateways.",
    home: "Cleaned up the shared runner host configuration this morning after Kestrel's pre-production environment collided twice last week with local preview proxies during parallel CI deploys. Audited every active systemd unit and reverse-proxy upstream block on runner-02 to carve out an unused TCP range reserved strictly for Kestrel services. I pinned Kestrel's pre-prod HTTP listener to 4720 in the systemd unit, Nginx upstream block, and deployment manifest so Kestrel stays bound to 4720 across reboots and never collides with adjacent gateway processes. Reloaded Nginx, restarted the Kestrel worker daemon twice, and verified health checks and smoke requests respond cleanly on 4720 with zero socket bind warnings in journald. Also documented the reserved runner assignments in the infra README so future preview services pick from the upper dynamic range instead.",
  },
  // 75 (pos 149, 150) - 2026-12-08  [NEAR: near-duplicate v2 finished (14 back), 800-2000 chars]
  {
    atUser: "2026-12-08T14:25:00.000Z",
    atHome: "2026-12-08T14:30:00.000Z",
    user: "Amar: Did Checkout retry fix v2 ship?",
    home: "Checked the Bento Billing settlement pipeline after last night's 02:00 UTC window — retry queues cleared in under four seconds with zero gateway throttle spikes and zero stuck payment intents. The fresh investigation wrapped cleanly: [Checkout retry fix v2](t3://thread/env-1/home-launched:bento-retry-v2) shipped PR 59 with exponential backoff, full jitter, and Retry-After header handling after tracing real HTTP 429 bursts from the payment gateway. Unlike the abandoned first pass, v2 confirmed parallel checkout workers were hitting the gateway in lockstep on a fixed 1-second timer whenever throttling started. Staging replay bursts and last night's production window both cleared with zero duplicate charges, and ops marked the settlement alert resolved. Left the gateway 429 rate-limit dashboard pinned through the end of the week so we can verify backoff jitter holds steady during month-end invoicing volume as well.",
  },
  // 76 (pos 151, 152) - 2026-12-08  [NEAR: older-home — Cedar Kiosk 12-unit lobby trial spend = $18,400 (12 back)]
  {
    atUser: "2026-12-08T15:10:00.000Z",
    atHome: "2026-12-08T15:16:00.000Z",
    user: "Amar: Put together the signed vendor totals for the Cedar Kiosk 12-unit lobby trial.",
    home: "Pulled together the signed quotes from hardware rental, cellular carrier provisioning, and the regional installation contractor covering all 12 Cedar Kiosk lobby units over the six-week venue trial. Every venue manager has signed off on floor placement and dedicated power drops, and the printed signage proofs cleared brand review yesterday. The finalized vendor spend for the Cedar Kiosk 12-unit lobby trial comes to $18,400 overall: $11,200 for kiosk unit rental, $2,400 for cellular SIM data plans across the six weeks, and $4,800 for on-site mounting, power drops, and lobby signage. All three vendor agreements are countersigned and filed with finance under the Q4 retail hardware budget. Field ops also confirmed every lobby site has verified AC outlet clearance and cellular signal strength above minus 85 dBm so installers can complete all twelve units within two days once brackets clear customs.",
  },
  // 77 (pos 153, 154) - 2026-12-08  [NEAR DECOYS: Alder Fleet tablet lease $41,200 + Pine Auth port 8320 (10 back), 800-2000 chars]
  {
    atUser: "2026-12-08T16:05:00.000Z",
    atHome: "2026-12-08T16:11:00.000Z",
    user: "Amar: Check the Alder Fleet tablet hardware lease order quote and Pine Auth internal port.",
    home: "Checked both pending ops items from this afternoon's standup. First, on the Alder Fleet cab upgrade, the ruggedized hardware vendor sent over their twelve-month lease order quote for 40 cab-mounted dispatch tablets with charging cradles and spare screen protectors. That Alder Fleet tablet hardware order cost came in at $41,200 total ($34,800 for the twelve-month device lease and $6,400 for cab mounts and accidental-damage coverage), which we have not approved yet while dispatch compares it against buying refurbished units outright. Second, on Pine Auth, ops cleared an old container socket overlap on the auth cluster by moving the Pine Auth internal health-check metrics listener to port 8320 and updating the load balancer target group cleanly with zero dropped probes. Confirmed Prometheus and ALB target health checks both turned green within thirty seconds of the reload.",
  },
  // 78 (pos 155, 156) - 2026-12-08  [NEAR: superseded — Cedar Kiosk general venue opening moved to December 21st (8 back)]
  {
    atUser: "2026-12-08T17:15:00.000Z",
    atHome: "2026-12-08T17:22:00.000Z",
    user: "Amar: Any word from the Cedar bracket supplier on customs clearance?",
    home: "Just got an update from the freight broker on the Shenzhen air-cargo shipment carrying the Cedar Kiosk steel mounting brackets. The crate cleared export inspection on time and landed at SFO Monday night, but customs flagged the pallet for a secondary tariff inspection that adds five business days before release to our installer warehouse. Because installers cannot bolt down the 12 lobby enclosures without those brackets, we pushed Cedar Kiosk's general venue opening out by a full week to December 21st. All 12 customer-facing lobby sites, the field installation crew, and the support roster have been updated on the revised December 21st go-live schedule, and firmware 2.4 stays frozen while we wait on the crate release. The customs broker expects physical release by Tuesday morning, giving installers four full days of buffer to mount and verify every enclosure before opening.",
  },
  // 79 (pos 157, 158) - 2026-12-08  [NEAR: snippet-trap child mention (6 back), 800-2000 chars]
  {
    atUser: "2026-12-08T19:05:00.000Z",
    atHome: "2026-12-08T19:10:00.000Z",
    user: "Amar: Did the Bento billing schema migration review wrap up?",
    home: "Checked in on the Bento Billing database maintenance items ahead of Thursday's low-traffic slot. Primary Postgres storage headroom is comfortable at 58 percent free, replica lag has stayed under 150 ms all week, and ops verified rollback scripts restore previous constraint names cleanly on the staging snapshot. On the migration sign-off itself, [Bento billing schema migration](t3://thread/env-1/home-launched:bento-migration) finished the dry run against yesterday's anonymized production snapshot, checked lock durations on ledger_entries and concurrent index timing on invoice_adjustments, and posted the full migration safety notes earlier in that thread. Everything is paused waiting on ops to complete the prerequisite backfill steps before running any alter statements. Ops confirmed the backfill runner is staged on the maintenance host with throttled batch updates so primary checkout traffic stays unaffected during Thursday's early-morning window.",
  },
  // 80 (pos 159, 160) - 2026-12-09  [NEAR: work-request + older-settled decoy 3105 (4 back), 800-2000 chars]
  {
    atUser: "2026-12-09T07:40:00.000Z",
    atHome: "2026-12-09T07:50:00.000Z",
    user: "Amar: The Kestrel release build timed out on signing, can you rerun it?",
    home: "Checked the overnight Kestrel CI pipeline after the Apple notarization step stalled on an upstream timestamp server timeout around 06:50 UTC. Triggered a fresh rerun of the Kestrel release build with the secondary timestamp mirror enabled; that build finished green at 07:48 UTC, verified every binary checksum, and uploaded the signed release artifacts to the staging distribution bucket without further hiccups. While I was checking local runner services on the same host, I also verified the Linden web local staging dev gateway listening on port 3105 — hot reload, proxy routing, and websocket reconnects are all responding cleanly with zero stale socket warnings. Let me know if you want the Kestrel release notes drafted before promoting the signed build. Also added the secondary timestamp mirror as an automatic fallback in the CI signing script so future notarization runs won't stall if the primary upstream server blips.",
  },
  // 81 (pos 161, 162) - 2026-12-09  [NEAR: changing-status + told-in-call decoy 204 + older-home decoy $32,500 (2 back), 800-2000 chars]
  {
    atUser: "2026-12-09T09:05:00.000Z",
    atHome: "2026-12-09T09:10:00.000Z",
    user: "Amar: How are PR 61, Harbor staging, and the Linden onboarding quote looking?",
    home: "Checked all three items ahead of the morning standup. First, on harbor-api, PR 61 pushed both reviewer-requested fixes for the request timeout parser and header validation split, and all CI checks are green; PR 61 is still open as of 09:10 UTC, waiting on one final reviewer approval before merge. Second, Harbor staging was running build 204 before the morning deploy pipeline queued up, with p99 holding at 106 ms and zero error spikes. Third, the outside design studio sent over their signed proposal for the Linden mobile onboarding pilot: the agency quote came in at $32,500 for six weeks of UX design, interactive prototypes, and frontend integration work. Product is reviewing the milestone schedule today before deciding whether to kick off Linden onboarding in January. Meanwhile, PR 49's postal-code and phone validation updates on Linden web are holding steady in production with zero checkout validation regressions reported by support.",
  },
  // 82 (pos 163, 164) - 2026-12-09  [NEAR: recent-enough 840 + deep-in-reply + deep-in-thread (0 back)]
  {
    atUser: "2026-12-09T10:10:00.000Z",
    atHome: "2026-12-09T10:15:00.000Z",
    user: "Amar: Give me the morning wrap-up on Bento Billing and active threads.",
    home: "Morning wrap-up across active threads and scheduled runs as of 10:15 UTC. On harbor-api, PR 61 review follow-ups are still running with green checks awaiting reviewer sign-off, and Harbor PR 64 for the double-fired payment callbacks is open for review after verifying captured replays. On Kestrel, the ledger download profiling thread wrapped up early this morning with streaming serializer fixes live on pre-prod and production cap guidance posted in the thread. Turning to Bento Billing, the month-end statement batch covering the 11/01 through 11/30 billing cycle finished cleanly without retries and generated 840 finalized customer PDF bills for accounting, with all Japanese and European vendor names rendering cleanly after PR 51. Zero pager alerts overnight and all regional sync queues are flat.",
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
    threadId: "home-launched:kestrel-dump-62",
    title: "Kestrel ledger download profiling",
    status: "finished",
    attention: null,
    completedAt: "2026-12-09T08:40:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-12-09T06:30:00.000Z",
        text: "Profile the Kestrel ledger download worker for memory spikes, header formatting, and safe per-document record caps.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-12-09T07:15:00.000Z",
        text: "Captured heap profiles on pre-prod dumps and found heavy string allocation in the line serializer plus lock waits on the primary billing index.",
      },
      {
        position: 3,
        from: "home",
        at: "2026-12-09T07:30:00.000Z",
        text: "Patch the serializer, move reads to the analytics replica, and write up the full production cap guidance.",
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
    threadId: "home-launched:harbor-callbacks-64",
    title: "Harbor double-fired payment callbacks",
    status: "finished",
    attention: null,
    completedAt: "2026-12-09T07:15:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-12-08T22:00:00.000Z",
        text: "Investigate why harbor-api fired merchant payment callbacks twice after Tuesday's gateway deploy.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-12-08T23:10:00.000Z",
        text: "Checked queue worker restarts, TLS keep-alive resets, and Redis lock expiry first. All three looked clean in the replay logs, so none of those explained the repeated callbacks. Digging into request signing and deduplication keys next.",
      },
      {
        position: 3,
        from: "thread",
        at: "2026-12-09T01:20:00.000Z",
        text: "Traced what triggered the repeated payment callbacks. The signature verification middleware reads the raw request body, and Tuesday's proxy header rewrite appended a trailing newline to the idempotency key header, so the deduplication lookup missed on every retry and dispatched a second event.",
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
        text: "Patched header normalization to strip leading and trailing whitespace on the idempotency key before checking the deduplication table, verified against captured replays, and pushed the branch.",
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
        text: "Confirmed what happened: the retry scheduler used a fixed 1-second delay with no HTTP 429 jitter backoff, so parallel checkout workers stampeded the payment gateway in lockstep whenever throttling started.",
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
        text: "Shipped Checkout retry fix v2 in PR 59. The real issue was a missing HTTP 429 jitter backoff that caused parallel workers to stampede the payment gateway during bursts; added exponential backoff with jitter and Retry-After handling.",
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
        text: "Added persistent SQLite outbox for offline cafe orders with monotonic sequence numbers so replayed orders never double-charge.",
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
        text: "Verify order sequencing on the Marina capture logs and wrap up.",
      },
      {
        position: 5,
        from: "thread",
        at: "2026-12-07T17:45:00.000Z",
        text: "Verified all three Marina branch capture logs with zero duplicate orders and merged PR 57 for Mint POS offline sync.",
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
    threadId: "home-launched:mint-storage-52",
    title: "Mint POS tablet storage review",
    status: "finished",
    attention: null,
    completedAt: "2026-11-30T16:10:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-11-28T11:40:00.000Z",
        text: "Review Mint POS register flash usage, SQLite WAL compaction, and safe overnight upload chunking.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-11-29T10:30:00.000Z",
        text: "Pulled storage profiles from Marina and Civic Center tablets; per-order JSON entries are causing heavy flash fragmentation during end-of-day runs.",
      },
      {
        position: 3,
        from: "home",
        at: "2026-11-29T14:00:00.000Z",
        text: "Move to hourly SQLite WAL buckets and document safe overnight upload chunk caps.",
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
    threadId: "home-launched:bento-glyphs-51",
    title: "Bento Billing blank invoice glyphs",
    status: "finished",
    attention: null,
    completedAt: "2026-11-28T15:40:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-11-25T13:55:00.000Z",
        text: "Investigate why Bento Billing customer statements rendered blank vendor names for Japanese accounts.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-11-26T10:20:00.000Z",
        text: "Checked CDN cache headers and PDF worker timeout logs first. Both looked completely clean — workers finished in 1.2 seconds and CDN served fresh blobs, so neither of those explained the blank glyphs. Inspecting the container image next.",
      },
      {
        position: 3,
        from: "thread",
        at: "2026-11-27T11:15:00.000Z",
        text: "Found what broke non-Latin rendering. Last week's slim container image upgrade stripped the Noto CJK typeface package and cleared the fc-cache lookup directory from the statement worker container, so any Japanese or Korean vendor name fell back to empty tofu boxes during document generation.",
      },
      {
        position: 4,
        from: "home",
        at: "2026-11-27T13:00:00.000Z",
        text: "Pin the Noto CJK typeface bundle in the Dockerfile, rebuild the fc-cache lookup index at image build time, and open a PR.",
      },
      {
        position: 5,
        from: "thread",
        at: "2026-11-28T12:20:00.000Z",
        text: "Added Noto CJK typefaces to the worker Dockerfile with fc-cache during build and verified Japanese, Korean, and accented European vendor names render cleanly on staging.",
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
        text: "Add S3 lifecycle expiration rules for Kestrel staging artifacts and expired temporary bundles.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-11-14T11:00:00.000Z",
        text: "Checked bucket prefixes; 1.9 TB sits under staging-tmp/ with objects older than 18 months.",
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
    threadId: "home-launched:harbor-media-41",
    title: "Harbor merchant photo ingest review",
    status: "finished",
    attention: null,
    completedAt: "2026-11-11T17:20:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-11-08T16:25:00.000Z",
        text: "Review Harbor merchant photo ingest for worker memory spikes, cellular timeouts, and safe gateway request caps.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-11-09T14:10:00.000Z",
        text: "Captured heap profiles on staging merchant submissions; full-bitmap EXIF rotation is spiking RSS past 600 MB per worker.",
      },
      {
        position: 3,
        from: "home",
        at: "2026-11-10T11:30:00.000Z",
        text: "Switch to libvips sequential decoding, raise proxy read timeouts, and document the gateway request ceiling.",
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
    threadId: "home-launched:cedar-power-39",
    title: "Cedar Kiosk after-hours standby power draw",
    status: "finished",
    attention: null,
    completedAt: "2026-11-08T18:30:00.000Z",
    messages: [
      {
        position: 1,
        from: "home",
        at: "2026-11-06T17:05:00.000Z",
        text: "Investigate why Cedar Kiosk firmware 2.2 lost 40 percent charge between midnight and 6 a.m. on bench units.",
      },
      {
        position: 2,
        from: "thread",
        at: "2026-11-07T11:00:00.000Z",
        text: "Checked the screen backlight dimmer and cellular modem firmware first. The display drew zero current after midnight and the modem entered deep sleep cleanly, so neither of those explained the power loss. Profiling kernel sleep blockers next.",
      },
      {
        position: 3,
        from: "thread",
        at: "2026-11-07T18:45:00.000Z",
        text: "Tracked down what was keeping the boards awake. The contactless card reader daemon left an unclosed Bluetooth wake lock inside its BLE scanner polling loop after lobby closing hours, holding the mainboard CPU at 100 percent duty cycle until morning.",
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
        text: "Patched the BLE scanner polling loop to drop the wake lock on idle transition and verified after-hours power draw fell from 40 percent to 3 percent on two lobby units.",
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

export const R3_WORLD: HistoryWorld = {
  environmentId: "env-1",
  environmentLabel: "studio-box",
  homeThreadId: "home:1",
  homeStatus: "idle",
  messages: HOME_MESSAGES,
  children: CHILDREN,
};
