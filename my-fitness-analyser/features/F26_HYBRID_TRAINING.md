# F26 · Hybrid training and background imports

## Member experience

Training opens on the planned session during the strength and aerobic foundation. Its seven dates open the same day and session in Workouts, with a separate check-in for a recent recording. The configured upcoming event takes precedence over the next confirmed long event in the imported plan. The running block starts on the Monday eleven weeks before race week. Race week is week twelve. When there is no imported plan, the existing latest-activity view remains available.

Weekly running distance follows required run kilometres Monday through Sunday. Optional kilometres are displayed separately. Explicit pauses and new user edits take precedence. Following the plan again records a revision threshold rather than overwriting historical goals. Without a positive plan target the member's saved setting applies.

Workouts reads structured run steps or recognises the existing walk, Tuesday march and cooldown instructions. It never adds a generic stretch routine. Training and Workouts share the four check-in answers, with deliberate selection of a watch recording before writing feedback. A candidate in the calendar does not count as a confirmed workout. Manual plan logs do not inflate watch distance.

Progress groups checked sets by primary body region. A unilateral working set counts once. The selected movement shows up to six comparable entries, separating bodyweight reps, seconds, per-hand kilograms, external weight and counterweight. The month comparison stays sport-specific, while the calendar includes all recordings and plan entries. No entry means missing evidence.

## Processing and privacy

- On signed-in app entry and workout changes, compare the current private snapshot with the member's digest index. Store parsed measurements immediately. A later edit supersedes the older job. A digest mismatch hides stale measurements.
- A current training sharing decision allows provider review. Supply only allowlisted set notation, measurement and equipment categories, checked state, anonymous movement order and an optional previous unit. A signed request and a fresh lease are required. Reject unexpected providers, paid responses, malformed rows and unsupported loads. Retain rule-based values on failure. Revoke outstanding work on preference change.
- Coaching uses a bounded, coded view of this week and fourteen days of recent workouts, recovery coverage, activity records, symptoms and goals. Brief generation remains an explicit action. Weight analysis retains its independent choice.
- Garmin jobs hold a sealed, expiring member token and checkpoint progress under the member's own access rights. New recordings commit ahead of older history and recovery reads. Postgres dispatches continuations through pg_net. Minute cron jobs recover expired leases. The browser observes changes and refreshes visible activity views. A prolonged outage can outlast the access token and require another authenticated visit.

## Verification

Run npm run check, npm run check:cloud and npm run test:prototypes. The database tests use PGlite with synthetic roles, transport and clock changes. Browser checks use Chromium and WebKit with isolated fixtures. Review dispatch status in cron.job_run_details, without logging any nonce, member token or source payload.

The three dated 20261216 migration files are transactional and were applied individually to the existing project. Its legacy migration ledger is incomplete. Compare installed functions and tables before any future bulk migration. Preserve workout snapshots during rollback. If a worker fails, pause its cron schedule and inspect the lease state before resuming.
