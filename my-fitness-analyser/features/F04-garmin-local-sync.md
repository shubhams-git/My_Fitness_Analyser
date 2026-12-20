# F04a: Garmin Personal API sync, local alpha

Implemented 5 November 2026 following the owner's request to progress with actual
API data. This advances manual Garmin sync ahead of the remaining F03/cloud work.

Open the local app and choose **Sync Garmin**. The server reads project `.env`
(`GARMIN_PERSONAL_API_KEY` or `API_KEY`); bearer tokens remain in memory. No
credential is accepted from or returned to the browser. Fixed official HTTPS
endpoints supply activity pages, detail and original ZIP downloads. Archives are
decoded in memory; entry names are never used as filesystem paths.

Sync paginates by 20, bounded at 1,000 activities. Supported running/walking
types enter the library; other types are explicitly counted as unsupported.
Repeated IDs are ignored within one list. FIT hashes attach manual imports to
Garmin IDs. Changed FITs retain canonical identity/check-ins, preserve originals
and update provider metadata. Conflicting duplicate check-ins stop the merge.
Failed files remain retryable; successful imports remain available. A full retry
revisits history idempotently rather than pretending a partial run was complete.
Garmin deletions never delete local history automatically.

401 triggers one token renewal. Throttling/transient server errors get bounded
retries. Redirects are rejected; response size and request duration are bounded.
One sync runs at a time. Last successful sync is retained across failed attempts.
No provider error body, key or bearer token is logged or persisted.

Garmin summaries and FIT summaries are retained separately; provider-local time
and the FIT UTC start are explicit. Activity identity and start time are checked
before attachment. GPS gaps stay missing. Display pace is withheld below 10m
recorded distance and above 60min/km; low-distance blocks also withhold pace.
Raw measurements remain unchanged. Available HR becomes the initial chart for
an otherwise unusable distance recording.

Live evidence: eight activities found, seven supported activities saved (four
walks, two runs, one track run), one breathwork entry unsupported. First pull
added six and attached one existing manual import. Repeat verification added
zero, updated zero, left seven unchanged, with no failures. The new FR965
treadmill recording has HR and no GPS; it is not assigned a fabricated route.

Automated: 14 tests cover token renewal, throttling, bounded archive parsing,
provider updates/check-in retention, backup metadata restoration, pagination,
partial failure/retry and existing import/storage contracts. Browser checks cover
real-data selection, missing GPS/distance, available-series selection, empty
check-in answers, phone controls and the sync action. Real-data artifacts and
library remain ignored. No owner answers are generated during verification.

This is explicit local sync, not scheduled background sync or a private online
deployment. Hosted Vercel remains a synthetic preview. Physical Safari and
private hosting/authentication/database setup remain separate gates.

Official references:
- https://developer.garmin.com/gc-developer-program/personal/personal-faq/
- https://developer.garmin.com/gc-developer-program/personal/swagger-docs/
- https://github.com/garmin/connect-personal-api-python

## Hosted sync reliability, 30 November 2026

The official Personal API returned the reported 97-minute run. Its archive
was 196,637 bytes and the original FIT was 480,341 bytes. The existing FIT
decoder accepted all 5,800 samples. Garmin JSON and FIT agreed on distance,
timer time, elapsed time and average and maximum heart rate. A production
reproduction hit Vercel's 300-second request limit. Account reported the
existing sync lease when the next request arrived. The old request would
perform 76 Garmin detail and file requests for the 38 supported recordings
in this account, with a full library write for each saved item.

Hosted sync now checks the newest list page first within the supported
history window, skips matching saved summaries and saves up to four
original recordings in a batch. The next request continues the scan.
An interrupted scan can restart with the newest page and retain saved
progress. Account and Training report saved recordings, partial failures
and a link to the latest changed session. Recovery runs after the activity
save. Hosted steps use the existing owner lease and a revision-checked patch
of changed records. The sync index omits route samples and the network write
carries only changed records and storage references. Supabase logged a
statement timeout on an initial batch write. Training now projects only
changed activities and the Garmin batch RPC has a 25-second database limit.
Apply `20261130180000_focused_garmin_writes.sql` followed by
`20261130183000_incremental_garmin_projection.sql` before deploying.

Production verification imported one recording from Account. Its activity ID
matched the original FIT hash, its detail opened, and Sessions displayed the
29 November 9.13 km run. A repeat sync reported no new Garmin activities and
Sessions retained one copy. The synthetic 5,800-sample regression also covers
a failed original download and resumption. All 187 application tests passed
with `node --test --test-concurrency=2 tests/*.test.mjs`.

The Personal API supplies activity summaries, original FIT recordings and
supported wellness data by pull. The open-source Taxuspt MCP implementation
uses `python-garminconnect` and Garmin's private endpoints. The independently
maintained danchupin MCP server uses the official Personal API and inherits
its data and access limits. MCP can expose tools to a chatbot. This app can
serve those tools over its own owner-scoped record, including check-ins and
goals alongside Garmin data.

Keep FIT originals in private Supabase Storage. Use Postgres for structured
activities, splits and computed metrics, and preserve source provenance.
For a future chatbot, query exact figures with read-only owner-scoped tools.
Postgres full-text search and pgvector can support retrieval over selected
text such as approved notes and coaching reports. A recording's GPS and
sensor samples belong in source files and deterministic calculations.
Moving recording details out of the shared compatibility snapshot is the
next scaling change when library size makes per-batch writes expensive.

- [Garmin Personal API overview](https://developer.garmin.com/gc-developer-program/overview/)
- [Taxuspt Garmin MCP](https://github.com/Taxuspt/garmin_mcp)
- [Independent MCP over the official Personal API](https://github.com/danchupin/garmin-mcp)
- [Supabase usage quotas](https://supabase.com/docs/guides/platform/billing-on-supabase)
- [Supabase hybrid search](https://supabase.com/docs/guides/ai/hybrid-search)

## Automatic hosted checks, 5 December 2026

The signed-in app checks Garmin after opening a linked account, resumes when
the app returns online or becomes visible, and checks again after ten minutes
while open. Account shows the latest successful activity check and offers
**Check now** or **Retry sync**. A renewal prompt appears when Garmin rejects
access. Manual retries bypass the normal interval and observe Garmin’s
rate-limit wait.

Apply `20261205100000_garmin_sync_checkpoint.sql` before releasing the app.
Supabase keeps the cursor, counts, status and retry time under the existing
owner-scoped lease. The next request verifies the previous page boundary and
restarts the scan if Garmin moved it. Existing recordings are matched before
requesting detail and FIT files. A lost acknowledgement can replay a batch
against the saved identity and original hash. Each committed batch can refresh
Training and Sessions while later work continues. Recovery runs separately,
normally once an hour, and can be refreshed by a manual check. Provider requests
retry transient failures within a deadline and respect longer retry delays.
The existing supported history window and activity types apply.

## Background sync, 20 December 2026

Production showed repeated `storage` errors on both connections while the old
cron job continued to run. A read-only provider probe took about 800 ms for the
activity list and about 500 ms each for detail and original, after a 1.3-second
token exchange. A rollback-only execution of the old library write hit the database
statement timeout. The old write rebuilt a 12–14 MB owner library, including routes,
even when the change involved a single activity or recovery update. Its retries
also depended on an expiring browser access token.

| Option | Trade-off |
| --- | --- |
| Garmin Business Activity API | Garmin can deliver activity events after Connect receives them. Requires an approved business integration. |
| Always-on worker polling Garmin Personal | Can poll on the same cadence without a browser. Adds a service to operate and remains subject to Garmin's data availability and rate limits. |
| Hosted scheduled Personal API with an app-open check | Uses the existing Supabase and Vercel services. The app can detect a run with a small list request and recover through a persistent queue after the browser closes. This is the current implementation. |
| Strava or unofficial Garmin sign-in | Adds a second source or relies on a consumer login flow and its changing authentication requirements. |

Supabase checks for due work every 15 seconds. An idle connection checks Garmin
roughly once a minute. Launch, foregrounding, and **Check now** can bring the
recent check forward. Discovery writes a small pending summary before FIT processing.
Training and Sessions display that summary, then refresh after the complete
record commits. History and recovery have separate schedules. The account's
provider backoff applies across tasks and a revoked key pauses the connection.

Each Vercel invocation receives a one-time task ticket. Its database lease limits
recording access to one owner and expires when the invocation finishes or stalls.
The stored member Garmin key starts the worker independently of Supabase Auth
sessions. The worker reuses an encrypted Garmin bearer briefly to limit Garmin
token exchanges. Recording commit and cache version update share one transaction.
The previous library remains readable and new recordings and changes are stored
per activity. Backups combine both stores. FIT downloads can retry independently.

Apply `20261220170000_garmin_live_sync.sql`, deploy the matching application, and
then apply `20261220170100_activate_garmin_live_sync.sql` to turn off the old
cron job and start the new scheduler. Pause `mfa-garmin-live` to stop scheduled
delivery. The new read path should stay deployed so saved recordings remain visible.

The latency target is to display a summary within 3–4 seconds of opening Training
when Garmin already serves the run and both services respond normally. Garmin
controls delivery from the watch to Connect and availability of the original FIT.
See the [Garmin delivery options](https://developer.garmin.com/gc-developer-program/)
and [Supabase Cron scheduling](https://supabase.com/docs/guides/cron/quickstart).
