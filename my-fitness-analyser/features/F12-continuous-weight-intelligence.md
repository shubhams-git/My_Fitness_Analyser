# F12 — continuous weight trend and Gemini insight

## Weigh-in feedback and insight variety · 21 December 2026

A confirmed new weigh-in reports its change beside the Save button. It compares
against the preceding scale reading, even when that reading falls outside the
visible chart range. A same-day entry can compare against an existing reading
from the same day. A backdated entry looks backward from its own date. The latest
comparison also appears in the weight summary.

Prompt `journal-insight-v4` gives the model relative observations, comparable
window medians, matched-gap comparisons and the latest reading's influence on the
smoothed line. The prompt asks the model to investigate several comparisons and
explain one in plain language. Each successful refresh uses a different angle
from the last three and rejects an exact repeat of those headlines. The lesson
can explain the recorded comparison or use the reviewed sources for scale
variation, measuring conditions, smoothing and BMI.

Apply `20261221090000_journal_refresh_context.sql` to pass prior findings across
changes in the weight record on the legacy route. Existing results remain
readable against the evidence they used. The durable route already has access
to its last saved finding, so both refresh paths use the same prompt and checks.
Use `scripts/qualify-analysis-route.mjs weight ergo --send --repeat` with a
verified gateway configuration to review full replies and repeat an unchanged
synthetic history.

Before changing the prompt, a live refresh found a faster recent decline but
paired it with familiar advice about scale fluctuation. In synthetic tests,
Gemini Flash-Lite sometimes restated a smoothing lesson under a new headline
or used a trend level as a difference. The revised prompt excludes recent
angles and lesson sources during generation. The validator rejects level
references used as differences and keeps the prior finding if an update fails.
Three successful hosted refreshes on the same data examined smoothing,
four-week medians versus the range, and short moves with or against the
trend. One attempt needed a retry. Reload preserved the final insight.

## Open interpretation · 18 December 2026

Journal gives GLM up to ninety days of relative weigh-ins and measured facts,
including verified comparisons when available. The model can find a pattern
outside the app's recorded observations and write its own explanation and
lesson. It can attach fact IDs as evidence and write in ordinary language, or
reference exact values inline. The app displays supporting measurements and
checks the citations and measurement direction. Existing insights remain
readable against their matching record.

The educational lesson is optional and distinct from the finding. General
guidance about short-term fluctuations and consistent measuring can carry a
source. [Cleveland Clinic on fluctuations](https://health.clevelandclinic.org/weight-fluctuations) ·
[NHS guide to recording weight](https://www.england.nhs.uk/wp-content/uploads/2021/06/PRN00916-how-to-record-your-weight.pdf)

Journal tries GLM through OpenRouter first. If that route fails, the existing
shared consent allows Ergo through the verified Vercel free-credit route.
Apply `20261218190000_journal_analysis_size.sql` before deploying the updated
Journal. It extends the shared credit reservation to Journal and allows its
cache entry to hold the interpretation and optional lesson.
See the [prompt audit](../docs/REPORT_PROVIDER_TRIAL.md#prompt-audit-18-december-2026).

## Educational Journal insights · 18 December 2026

Account → Privacy & display → AI data sharing covers both hosted gateways,
Journal, Training and background set review. An earlier, narrower permission
waits for a fresh approval. One consent revision gates new provider requests
and publication. Turning sharing off clears queued lift payloads and leaves
the recorded measurements available.

Journal examines measured comparisons before requesting prose. It compares
two non-overlapping four-week windows when each contains at least five recorded
days spanning fourteen days. It also compares an unusual reading with the
member's own short changes at the same interval, or counts short moves against
the longer smoothed direction. The thresholds are display heuristics. GLM
receives eligible patterns and their cited facts. It explains one pattern
using the approved references. The app supplies the matching educational
lesson and an optional source. [Cleveland Clinic on fluctuations](https://health.clevelandclinic.org/weight-fluctuations) ·
[NHS guide to recording weight](https://www.england.nhs.uk/wp-content/uploads/2021/06/PRN00916-how-to-record-your-weight.pdf)

Apply `20261218150000_unified_ai_sharing.sql` before promoting the new Account
and Journal assets. Earlier sections describe the prior Gemini implementation.

8 November 2026. Owner supplies MASS reference and explicitly requests a continuous
curve across unrecorded days, sleek presentation and engineered Gemini analysis.
This supersedes F11's broken raw-value line as the primary weight visualization.

Design plan: retain Field Notes carbon canvas #080E16, surface #111C29, text
#F2F7FC, muted #B8C2CE and the existing blue heartRate token; no new palette.
Use Manrope for trend figures/copy; Barlow stays in app titles. Primary white
trend, subtle downward area fill, muted actual-reading dots with deviation stems.
One trend card followed immediately by a concise insight; entry remains beside it
on desktop and first on mobile. Avoid extra metric series, glows and detached
sliders. Use direct/keyboard/day-button inspection and accessible source entries.

Method: calendar-aware exponential average, seven-day half-life, initialized from
all available daily average readings before applying a viewport window. Smooth
joins connect daily interpolated trend values across missing days. After the last
weigh-in, hold its trend level without extrapolating a slope; dashed tail and
dated label identify the held estimate. Actual values/timestamps stay unchanged.
No stored rows are created for interpolated/held days. No observations at all
still yields an empty state. The screenshot is a visual reference, not a newly
authorized weigh-in import or proof of a particular smoothing formula.

Gemini design: separate versioned weight opt-in, explicit generation, a reversible
setting on the insight card and private per-member reports/audit. Existing run
sharing remains independent. Minimise the payload to daily-average weight,
relative day offsets and calculated facts; exclude identity, absolute dates,
notes, GPS, credentials and source files. No database or browser tool for the LLM.

The evidence covers up to 90 days ending at the last observation, includes its
age and uses recorded days only. Recent weekly rate is the median of observed
pair slopes at least seven days apart, requiring four days spanning two weeks.
Trend, rate, variation and coverage are deterministic; Gemini ranks/interprets
them. No goal, fat/muscle change, safe/ideal weight-loss rate or cause is inferred.
Stale history requires an age citation and a fresh-reading next step.

Request-specific JSON schema bounds one headline (16 words), explanation (55),
evidence references, supported focus and next-step enums, and 1–2 evidence chips.
All quantities use fact placeholders. Ajv plus semantic gates reject unbound
numbers, unknown facts, unsupported finding kinds and selected physiological
claims. This reduces risk; it does not prove every prose claim is entailed.

Use the deployment's supported Flash model, high thinking, store:false, bounded
output, 90-second timeout and confirmed Free-tier flag. No automatic retries,
paid fallback or billing changes. Cache by owner/evidence/model/prompt/schema;
show stale reports explicitly. Check data again before publication and consent
again before transmission and in the transactional finish function. Owner-only
RLS, scoped functions, per-member request claim, rate limits and cancelled pending
results on opt-out follow the existing run architecture. Add three weight-specific
tables to complete exports. New measurement/import activity invalidates evidence.

Reference: official [Interactions API](https://ai.google.dev/gemini-api/docs/interactions),
[structured output](https://ai.google.dev/gemini-api/docs/structured-output) and
[pricing](https://ai.google.dev/gemini-api/docs/pricing), retrieved 8 November 2026.
Google documents a schema subset and unenforced constraints; application-side
validation remains required. Gemini 3.6 Flash currently lists free input/output
including thinking. The flag records operator confirmation, not a universal cost
cap if their project tier changes. Free-service terms and human-review/data-use
disclosure remain linked in the member sharing choice.

Verification completed: 76 automated tests pass. Synthetic PostgreSQL UI tests
exercise opt-out/generation/reload and responsive chart inspection. Production
migration/deployment/model output and final evidence are recorded below when done.

Production: bc37543 and citation refinement ef10668 deployed successfully; d474716
keeps generation feedback consistent across journal reflows. The three new tables
have RLS enabled and anonymous generation denied. Owner's explicit request was
used to enable his separate weight sharing choice; no other member was opted in.

The first real request returned 503. A second returned an insight rejected by an
overly narrow focus-citation rule. A bounded manual diagnostic request against the
same configured free model preserved its response privately and showed a valid
reading-count citation, where the validator had demanded recorded-day count.
Equivalent relevant count/magnitude facts are now accepted; all cited quantities,
length, identity/schema, unsupported-claim and freshness gates remain. A regression
case covers that exact citation distinction. Prompt v2 prioritizes a numerical
pattern over a historical-review title. Rejection categories are logged without
provider content, health values or secrets. No model or paid fallback was used.

Synthetic preview: phone 375/390px and landscape show no horizontal overflow;
Home/End/day inspection, actual vs held labels, consent decline/re-enable,
generation, cached reload and opt-out hiding were exercised. IAB override reset
and preview tab closed after checks. Physical iPhone Safari remains unverified.

Expanded production backup downloaded successfully. All three weight-AI tables
are included; original MASS bytes and every source hash verify, all 29 body rows
match the preceding release, and no test session was added. Evidence is ignored
under private-data/journal-qa/f12-backup-check.json and f12-backup.json. The supplied
MASS screenshot's displayed current weight/goal were not imported as new records.

Final live verification: the corrected production request generated one validated
Gemini 3.6 Flash/high-thinking insight, persisted with prompt weight-coach-v2. It
survives reload without a new model call. Headline quantities match calculated
trend change and span; the explanation cites the last-reading age. Rendering
polishes unit phrasing without changing numerical content. The final expanded
backup includes that complete report, validates its schema and canonical evidence
after a JSONB round-trip, verifies every original hash, and retains unchanged body
rows. Private evidence: f12-final-backup.json. No credential or private data in Git.

At 200% native Chrome zoom, document width equals scroll width (419 CSS pixels);
the actual insight remains readable. Restored the original 75% zoom. The chart
uses clean half/whole/two-kilogram axis steps rather than arbitrary fractions.
76 full-suite tests, targeted chart/contract regression checks and foundation checks
pass. Final app release 4b0ce8f is pushed to master and Vercel reports success.
Screenshot: private-data/journal-qa/f12-trend-and-insight.png. Final page has zero
range sliders and no captured console errors. Temporary preview/SQL tabs are
closed, viewport override reset, Chrome zoom restored to 75%, and the verified
production journal tab is retained. The loopback fixture is stopped at handover.


Prompt weight-coach-v5 adds a short “Worth knowing” note to the same Gemini
response. It can share a practical habit or established research takeaway
separately from the evidence-linked trend and advice. The existing report
JSON stores the note. Older reports remain readable and can be refreshed.
Invalid note text is omitted independently of the main report.

Prompt weight-coach-v6 asks for a specific mechanism, measurement concept or
counterintuitive finding and why it matters. It excludes generic reminders.
Older reports remain available with a refresh action and omit the earlier note.
