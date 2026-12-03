# F05a: training overview and bounded Gemini lab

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
