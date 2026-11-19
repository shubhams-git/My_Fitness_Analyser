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
