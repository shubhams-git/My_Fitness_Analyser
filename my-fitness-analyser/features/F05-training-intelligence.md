# F05a: training overview and bounded Gemini lab

## Training prompt refresh · 18 December 2026

The hosted brief starts from the next actual training opportunity and gives
the model room to decide which evidence matters. The decision context informs
the recommendation. An easy run can be shaped by the athlete's reported effort
and recovery alongside the volume target. Supporting findings may be one
sentence and teaching may build on a fact the verdict already uses when it
adds another implication. A successful model brief shows education when the
model supplies a supported lesson.

Response checks retain fact attribution and protect the distinction between an
observation and a prescription. A historical maximum, a fast closing split
and a recorded heart rate have their own contexts. A malformed secondary
finding can be dropped while retaining a usable brief. See the
[prompt audit](../docs/REPORT_PROVIDER_TRIAL.md#prompt-audit-18-december-2026).

Owner-directed, 5 November 2026. Supabase work is deferred. Ship a useful local
overview from the actual Garmin data and a separately labelled synthetic-only
analysis pipeline. Use the accepted Field Notes athletic identity.

## Acceptance

- `/training` displays real locally imported activities plus historical summary
  evidence. Last-90-day/all history and running/walking filters work; session
  and chart links open existing activity detail and check-in.
- Weekly distance, actual HR samples, recorded pace and sensor coverage have
  explicit units, null states, time bases and source distinctions. No inferred
  fitness/readiness score, invented GPS or fabricated measurement.
- Explicit Garmin sync refreshes the local record. Library, backup and detail
  flows remain intact. No database dependency is added.
- Gemini is synthetic-only, regardless of key presence. Server forces one
  strict-schema review tool. Local schema/semantic checks run before caching or
  rendering. Chart data comes from deterministic evidence, never model arrays.
- Missing-key, pending, invalid-response and retry states are clear. Official
  docs inform the REST interface and selected model. No live model success is
  claimed until a real synthetic-only call passes.
- Actual desktop/mobile renders, keyboard links, filters, source-limited states,
  motion preference and automated data/response tests are checked.

## Design

Retain Barlow Condensed/Manrope, carbon, signal orange and glacier blue. Broad
typographic hero and a real sensor trace lead into volume, sparse session pace,
coverage, concise observations and the session book. The lab is visibly separate.
Coordinated entrance, trace drawing and bounded section reveals respect reduced
motion and a persisted motion toggle. Native scrolling and immediate navigation
remain available. Existing activity detail is preserved at `/` and `/app.html`.

UI/UX Pro Max and frontend-design informed the hierarchy, accessible targets,
source-aware chart presentation and art direction. The skill's generic palette
recommendation was not adopted over the owner's accepted athletic tokens.

## Implementation and limits

See [engineering contract](../docs/GEMINI_ANALYSIS.md). Current analysis context
excludes check-in answers, strength/MASS and raw streams. No live Gemini request
has been made: owner confirmed billing, key not yet added, synthetic only.
Public preview stays synthetic and does not expose Gemini generation. The
previous private-cloud candidate is retained but its provisioning is deferred.

## Hosted Training refresh with Ergo

Apply `20261203090000_training_ergo_credits.sql` before enabling the hosted
route. Set the server-only `AI_GATEWAY_API_KEY` and
`FITNESS_VERCEL_FREE_GATEWAY_VERIFIED=1` for the verified prepaid free-credit
team. This setting attests that the team has the previously verified budget,
automatic top-up is off, and purchased credits, Token Pass, provider credentials
and paid add-ons are absent. Clear it if the account configuration changes.
Existing OpenRouter consent remains valid for OpenRouter. Members can approve
Vercel AI Gateway and Amazon Bedrock in Training's AI settings.

Each eligible refresh reads the official Ergo model page's Bedrock Free Credit
badge, the authenticated team HTTP availability and balance, and the endpoint's
prices. It pins only Bedrock and reserves a conservative maximum in Postgres
across members and server instances. The quote counts request bytes plus provider
framing, prices the full output cap including reasoning, uses the highest applicable
published rates, and includes 10% cost headroom and a US$0.01 balance margin.
Holds expire after ten minutes to cover timed-out work and balance reporting lag.
OpenRouter handles denied or uncertain checks and failed or invalid Ergo responses.
The same application database coordinates all Training requests using this balance.

Vercel publishes team admission, balance and generation receipts through its REST
API. Its public model table supplies the separate Free Credit signal. Layout changes
fail closed. The API does not expose the credit source, automatic top-up, the team
budget, or a per-request price lock. The verified account settings and Vercel's
prepaid free-tier enforcement provide the final spending boundary. Requests from
outside this application do not participate in its Postgres holds.
[Vercel REST API](https://vercel.com/docs/ai-gateway/sdks-and-apis/rest-api) ·
[Free-credit and prepaid rules](https://vercel.com/academy/ai-gateway/use-ai-credits) ·
[Ergo provider catalog](https://vercel.com/ai-gateway/models/amazon/ergo-1.0)

Verification results are recorded in STATE.md at the iteration boundary.

## Analysis reliability · 18 December 2026

The live OpenRouter endpoint catalog returned no endpoints for the former
Journal Baidu model or the Training Meta fallback. The NVIDIA and Liquid free
routes rejected synthetic requests with provider data collection denied.
Decart served GLM 5.3 at zero cost with that policy. Low reasoning produced a
validated Training brief in about 14 seconds. Vercel AI Gateway served a
validated Ergo brief through Bedrock in about 28 seconds with a credit receipt.
Journal selected a validated finding in about six seconds, and the lift worker
validated a synthetic set response in about four seconds. These are synthetic
measurements from one audit. [OpenRouter GLM 5.3](https://openrouter.ai/z-ai/glm-5.3:free) ·
[OpenRouter routing options](https://openrouter.ai/docs/guides/routing/provider-selection) ·
[Vercel Ergo](https://vercel.com/ai-gateway/models/amazon/ergo-1.0)

Journal shares shortlisted findings, relative coverage and measured trends
only with its existing independent opt-in. It restores a validated selection
after reload. Both features check that the evidence still matches before
saving. Concurrent refreshes share one active lease. A failed refresh keeps
the last validated result for current evidence,
or the recorded analysis when no model result is available. The browser
continues an initiated update across in-app navigation. Lift review validates
the model, provider, completion status and zero cost before interpreting the
allowlisted set rows.

Apply `20261218120000_analysis_refresh_leases.sql` before promoting this release.
It adds Journal cache reads and makes refresh leases releasable.

## Durable analysis refresh, 20 December 2026

The Training incident combined an Ergo response rejected during validation with an
ineligible GLM endpoint. Training and Journal now support a 90-second job that
continues after reload or close. The client submits its current authenticated
analysis ticket and reads the job state. The Vercel worker confirms the signed
evidence, consent and source revisions, and records each outbound attempt before
dispatch. A recovered lease will skip a previously reserved route. The current
recorded insight and the last validated AI result have separate storage from the
job. Previous AI analysis is dated and collapsed when its evidence has changed.

Training supplies up to five recent runs and a bounded set of decisive facts.
The validator checks the decision independently of optional notes and findings.
Journal keeps the open-ended, evidence-linked finding. Workouts analyses only
ambiguous checked sets with an allowlisted notation and uses local parsing
for the current log, including while an older result is being replaced.

Apply `20261220180000_durable_analysis_refresh.sql` and
`20261220180100_lift_analysis_routing.sql` in order, then deploy the matching
application. Both migrations begin with the existing routes still active.
`analysis_refresh_policy` controls each surface. Set `mode='durable'` and give
it an explicit list of qualified route IDs. `mode='recorded'` stops new requests
and clears pending work while keeping saved results. Enable Training first,
then Journal and Workouts after the Training phone check. The previous Gemini
endpoint acknowledges retired traffic. The new worker needs no member token.
It uses `ANALYSIS_JOB_SIGNING_KEY` or the existing server-side Garmin credential
encryption secret. Reissue tickets by reloading after changing the secret.

`node --env-file=<verified-configuration> scripts/qualify-analysis-route.mjs training ergo --send`
exercises the current payload and validators with ten synthetic cases. Use
`weight` for Journal and `lift` for Workouts. A 90% validation rate is the minimum for promotion.
Review the sample conclusions and the route’s data-handling policy before
allowing member data. The command does not admit a route into production.
OpenRouter requests require a zero-priced, data-collection-denied route.
Ergo uses the verified free-credit configuration and conservative reservations.
Receipt checks can repeat while the worker holds the lease. They do not resend
the inference. Stored attempt traces contain status, timing, usage and stable
outcome codes. Prompts and rejected drafts stay out of the traces.
