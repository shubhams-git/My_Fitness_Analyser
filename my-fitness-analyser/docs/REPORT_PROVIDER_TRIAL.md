# Training and Weight report provider trial

The local trial uses generated data only. The hosted routes and sharing
settings are outside this experiment.

## Report design

The experiment reuses the current recorded Training report and adds a
recorded Weight report using the app's existing smoothed trend and evidence
contract. It prepares secondary observations for documented changes in
running volume, limited HRV coverage and a weigh-in that departs from the
smoothed trend. Every display string, measurement, citation and suggested
check can be assembled locally.

The volume and weight thresholds are presentation heuristics. They represent
which observations the experiment surfaces and carry no physiological
interpretation. The HRV example describes how missing nights affect the
representativeness of an average.

The selection experiment gives a model only the approved cards and lead
facts, then accepts two string identifiers. Unknown IDs, invalid actions,
extra response fields and malformed JSON fail validation. The app assembles
display text from its own observations and measurements. The deterministic
selector independently produces a report and chooses a secondary card
without any request.

## Repeat the comparison

Run these commands from the app directory. Live probes use keys in the local
ignored `.env` and call the named provider directly.

```powershell
node scripts/compare-report-providers.mjs recorded
node --env-file=.env scripts/compare-report-providers.mjs cloudflare @cf/openai/gpt-oss-120b
node --env-file=.env scripts/compare-report-providers.mjs gemini gemini-3.1-flash-lite
$env:REVERSE_BENCHMARK_CARDS = 'true'
node --env-file=.env scripts/compare-report-providers.mjs cloudflare @cf/openai/gpt-oss-120b
Remove-Item Env:REVERSE_BENCHMARK_CARDS
$env:BENCHMARK_NOTE_ONLY = 'true'
node --env-file=.env scripts/compare-report-providers.mjs cloudflare @cf/openai/gpt-oss-120b
Remove-Item Env:BENCHMARK_NOTE_ONLY
```

Eight cases cover ordinary and sparse Training, patchy and absent recovery,
and falling, temporarily elevated, stable and stale Weight. In the education
experiment the model receives observation and measurement labels in place of
the values and runs only on cases where the app selected a secondary finding.

Each output line records HTTP status, local validation, latency and token
usage when returned. Cloudflare returns neuron use. The `recordedChoice`
field is the deterministic selector's expected result for a fixture. A match
only measures agreement on the observation. The notes also require manual
review for factual accuracy and usefulness.

## Results, 20 November 2026

| Shortlist selection | HTTP 200 | Accepted selections or skips | Agreed with recorded selector | Median successful HTTP response |
| --- | ---: | ---: | ---: | ---: |
| Cloudflare GPT-OSS 120B, two passes | 16/16 | 15/16 | 13/16 | 2.20 s |
| Gemini 3.1 Flash-Lite, two passes | 14/16 | 14/16 | 13/16 | 6.52 s |
| Cloudflare GPT-OSS 20B | 8/8 | 5/8 | 5/8 | 4.36 s |
| Gemini 3.8 Flash | 1/8 | 1/8 | 0/8 | 30.38 s |

Across the free-prose, shortlist and education experiments, there were 84
requests. Cloudflare returned HTTP 200 on 40 of 40 and reported 707.2
neurons total. Gemini returned HTTP 200 on 29 of 44. The other responses
were overloads or client timeouts. The compact Gemini 3.8 run had two
503 responses and five timeouts.

The second pass reversed the offered card order for both main candidates.
Cloudflare GPT-OSS 120B selected running volume over the more relevant HRV
coverage caveat in both passes. Gemini Flash-Lite made that choice once. The
recorded selector chose the caveat in both cases. The isolated scale rise
card displayed the latest value next to the smoothed trend and suggested a
follow-up measurement. The ordinary falling and stable cases did not produce
an outlier card.

In the earlier free-prose experiment, Cloudflare 120B had eight HTTP successes
and five locally accepted responses. Gemini 3.1 Flash-Lite had six successes
and four accepted responses. Gemini 3.6 Flash had four successes and three
accepted responses, with one HTTP 503 and three client timeouts. Valid shape
alone did not ensure editorial quality. Some accepted responses repeated a
next step or inferred changes in effort that were absent from the evidence.

The educational-note experiment accepted two of four outputs from Cloudflare
120B and Gemini Flash-Lite. Cloudflare 20B's only mechanically accepted note
incorrectly said missing nights lower an HRV average. Missing values can move
the observed average either way. The recorded report includes a reviewed
explanation on each eligible observation.

Recommendation: use the recorded report as the default. Cloudflare GPT-OSS
120B is the leading candidate for optional AI if a subsequent experiment
finds a specific task where it consistently adds value. The sample measures
behavior on this account and these fixtures, and does not establish uptime.

## Cloudflare hard-schema follow-up

The follow-up requested `reasoning_effort: high`, put the response contract
directly in the system prompt and repeated the verification instruction in
the user message. The API also received a strict JSON Schema. Workers AI
rejected the `uniqueItems` constraint. The full prompt and local Ajv validator
retain it while the provider decoder receives the supported subset. The
full-report runner passes successful JSON through the existing application
validators and further checks duplicate observations, repeated units and
incorrect rendering of signed weight changes.

```powershell
node --env-file=.env scripts/compare-report-providers.mjs cloudflare @cf/openai/gpt-oss-120b high hard
node --env-file=.env scripts/probe-cloudflare-reports.mjs
```

The hard-schema selector chose the intended observation or skip on all
eight generated cases, including the HRV coverage case that it missed in
both previous passes. The prompt explicitly prioritizes material recovery
coverage before other observations. The app generated all eight displayed
results from its own evidence and reviewed wording.

All four high-reasoning education notes passed the basic mechanical
checks. Manual review found an irrelevant assumption about how running
volume is averaged and an inaccurate statement about the effect of
outliers on an average. A schema cannot evaluate those claims.

The full reports used an initial completion cap of 4,096 tokens and a
follow-up cap of 8,192. Three initial Training requests hit the lower cap.
The final eight requests all returned HTTP 200 and finished in 36 to 100
seconds. Seven failed the report checks during the run. The remaining Weight
report passed the earlier checks, then failed offline replay with the final
signed-measurement rule. The final pass was zero of eight. Issues included
raw measurements, repeated units, unsupported fatigue inferences and
prescribed pacing targets without evidence.

Across the follow-up there were 36 synthetic requests and 7,510 neurons
reported. Four requests returned HTTP 400 for the unsupported grammar
constraint before the schema was adjusted. The quality results support
shortlist selection as an experiment and leave the hosted provider
configuration in place.

## OpenRouter and xAI follow-up, 27 November 2026

The local xAI inference key was recognized, but the language-models API
returned HTTP 403 because the team had no credits or licences. No credit
was purchased. OpenRouter authenticated with a 50-request free daily quota.
The live test uses synthetic Training and Weight evidence only.

```powershell
node --env-file=.env scripts/probe-openrouter.mjs baidu/ernie-5.5-flash-preview:free select
node --env-file=.env scripts/probe-openrouter.mjs nvidia/nemotron-3.5-super-vl:free select
node --env-file=.env scripts/probe-openrouter.mjs baidu/ernie-5.5-flash-preview:free full '^(training-(normal|patchy-recovery)|weight-(isolated-rise|stale))$' synthetic low
```

The probe checks the actual model catalog and endpoint before any generation.
Each route must have an explicit `:free` model ID, structured-output support
and zero listed prices. It pins the provider, requests zero maximum prompt,
completion and request prices, disables fallback, and checks the response for
zero cost. The synthetic benchmark uses a 20-second selection budget and a
40-second full-report budget. Provider responses pass through the app's schema
and evidence checks.

| Route and task | Expected result | Timing of passing calls |
| --- | ---: | ---: |
| OpenRouter ERNIE 5.5 Flash Preview, selection with low reasoning | 8/8 | Median 2.72 s, range 1.47–3.78 s |
| OpenRouter ERNIE 5.5 Flash Preview, default selection | 7/8 | One completion hit its token cap |
| OpenRouter NVIDIA Nemotron 3.5 Super VL, default selection | 7/8 | Median 7.52 s, range 3.01–16.11 s |
| OpenRouter Liquid LFM 3 1.7B, default selection | 1/4 | Three completions hit their token cap |
| Cloudflare GPT-OSS 120B, low-reasoning control | 3/4 | Four valid responses in 1.48–4.67 s, one chose a different finding |
| OpenRouter ERNIE and NVIDIA, full reports across reasoning settings | 0/18 | Truncated replies, evidence rejections, a timeout or a provider rejection |

OpenRouter's free router produced a valid smoke response, but direct Ant
Digital and Particle inference requests encountered upstream rate limits.
Baidu refused to disable reasoning on its free endpoint. At low effort,
three completed full-report requests still ran through the output token
budget, while a fourth returned HTTP 429. The OpenRouter account showed
39 of 50 free requests used and zero billed usage after the trial.

The initial strict-retention test found no eligible endpoint for four
structured-output chat models. The two free entries in the ZDR endpoint list
were Perplexity decision models, and both rejected Chat Completions. The owner
said zero data retention is optional for their data. The benchmark still sent
only generated fixtures.

The migration proposal is to make recorded reports the immediate Training and
Weight result, and remove Gemini from analysis. An optional provider can
select or enrich an observation asynchronously within a shared deadline.
ERNIE 5.5 Flash Preview with low reasoning is the first candidate for the
validated selector. Keep NVIDIA available for retesting as free endpoints
change. This fixture set shows that the selector can return the intended
result and does not establish production uptime or a benefit over the
recorded selector's own ranking.
Discovery should refresh the catalog off the request path and exclude
disappeared or newly priced routes immediately. Candidate models should earn
promotion with synthetic validation and recent latency and completion scores.
An empty allowlist, failed call or exhausted quota leaves a usable recorded
report. There is no production routing change in this follow-up.

## Local migration and release order

The local implementation returns the recorded report from the existing
Update Analysis endpoint. Its client starts a separate optional enrichment
request after displaying the report. OpenRouter sees only the shortlisted
facts and returns identifiers. The app validates these and renders its own
copy. Timeout, rate limit, expired route, invalid output and missing or
unconfigured credentials leave the recorded report available.

Apply `20261127120000_openrouter_analysis.sql` and
`20261127130000_openrouter_rotate_each_call.sql` before the application release.
Set `OPENROUTER_API_KEY` in the server environment and optionally add
`OPENROUTER_API_KEY_2` through `OPENROUTER_API_KEY_10` as needed. The database
assigns each explicit refresh to the next configured key across instances.
The app sends configured keys directly and does not request account metadata
or filter keys by account identity. A failed provider request leaves the
recorded result available; the next explicit refresh advances to the next key.
Members opt in to the provider separately for Training and Weight.

Six configured test keys were exercised with synthetic requests. Vercel
production is reachable through the CLI and still uses its existing Gemini
configuration. Release order is database migrations, OpenRouter key
configuration in Vercel, deploy, then verify Update Analysis through the
hosted app.

```powershell
node --test tests/openrouter-update.test.mjs
$env:FITNESS_LIVE_OPENROUTER='1'
node --env-file=.env --test tests/openrouter-update.test.mjs
Remove-Item Env:FITNESS_LIVE_OPENROUTER
```

The optional live form uses one completion request with generated Training
data. The test covers the private routes, consent and cache migration,
ten-slot rotation, fresh report rendering and a simulated OpenRouter 429.

## Maintain the Training model list

Training tries NVIDIA Nemotron 3.5 Super VL, Particle-1 and ERNIE in that
order. Each provider attempt can run for 150 seconds within a 255-second
provider budget. A daily quota rejection tries the same model with the next
configured key. Provider throttling, invalid output and model failure move
to the next model. A shared Supabase sequence rotates attempt slots across
members and deployments. The app keeps the latest matching validated report
when all attempts fail.

Each route has a pinned provider and a five-minute endpoint eligibility
cache. Routes with missing endpoints, nonzero pricing, or unsupported
structured outputs are skipped. Requests also set a zero-price cap. A
completion that reports a missing route invalidates its eligibility for the
cache window.

Refresh the candidate list with public metadata only:

```powershell
node scripts/review-openrouter-coaching.mjs
```

Use this command only with the configured owner's authorization. It loads
one owner's stored running library through read-only Supabase access and
passes the same bounded evidence and output checks used in Training:

```powershell
node --env-file=.env scripts/review-openrouter-coaching.mjs --benchmark-owner --start-slot=3
```

To evaluate a new route, append the returned values as
`--model=… --provider=… "--provider-name=…"`. The optional
`--show-brief` prints coaching prose and cited measurements for a private
review. Keep that output out of Git and CI logs.

Benchmark on different configured keys and across more than one time window.
A candidate must return an attributable zero-cost response, usable citations,
a defensible conclusion and a distinct actionable cue. Review how the
provider may use the data before adding its route to `trainingRoutes`.
Order the verified routes by repeatability, coaching quality and latency.
Run the routing regression tests before promotion. Missing routes stop
receiving training evidence automatically. New routes require explicit
promotion after review.

## Prompt audit · 18 December 2026

The hosted surfaces are Journal, Training, and background set notation review.
This audit also covered the local synthetic lab, the older Gemini coaching and
weight request builders, provider research scripts, and the standalone plan
generator. The standalone planner and the Gemini requests use their existing
output contracts.

The configured owner's saved Journal result reused both the chosen candidate's
headline and its prepared comparison. The old prompt supplied the editorial
answer and required every selected fact in the prose. On a generated mixed
weight record, the old GLM prompt returned a viable headline but published
literal counts where the validator required placeholders. The older provider
trials below independently found redundant advice and an invalid explanation
about how missing HRV observations affect an average.

On a generated Training record, an old GLM brief repeated the negative-split
finding in the lead, advice and teaching card. It described flat heart rate as
evidence for a faster finish carrying no extra cardiovascular cost and
recommended starting at closing pace. The result passed the prior checks.
The same in-scope production cache had no Training draft available for this
comparison. [Limits of heart-rate monitoring](https://pubmed.ncbi.nlm.nih.gov/9830823/)

The updated prompts name the decision or reader task, provide the evidence and
keep the response contract separate from editorial guidance. Journal can
develop a new finding from the measured series and attach supporting IDs
without repeating figures in prose. Training can prioritise the decisive
signal and teach from shared evidence when the lesson adds something. Test
content separately from successful HTTP status and valid JSON. Review the
usefulness of the conclusion, support for the claims, repetition across
fields, the practical next step and the handling of sparse or contradictory
evidence. [Reasoning prompt guidance](https://developers.openai.com/api/docs/guides/reasoning-best-practices) ·
[Evaluation guidance](https://developers.openai.com/api/docs/guides/evaluation-best-practices) ·
[OpenRouter structured outputs](https://openrouter.ai/docs/guides/features/structured-outputs)

In the revised Training test on the same generated record, Ergo distinguished
a faster final split from sustained faster pace between halves. It used that
distinction to recommend a familiar-distance conversational run with an effort
check. The lift classification probe correctly identified same-movement
dumbbell shorthand, bodyweight and assistance. Provider tests also recorded
OpenRouter rate limits and Ergo reasoning or receipt limits. The app validates
and saves only a complete supported result. Incomplete responses can fall
back to the other configured gateway or the recorded brief.

GLM's revised Journal request passed after a targeted format repair on the
mixed daily record. Ergo, through the Journal fallback and its guarded
reservation, found a rise followed by a decline in a generated two-window
record whose overall smoothed result was nearly flat. Its lesson connected
the latest low reading to checking whether subsequent readings sustain the
direction. The live requests used synthetic observations. In these small
trials, useful evidence and an actionable explanation mattered alongside
valid response shape.
