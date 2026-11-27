import { coachingViews } from '../analysis/coaching-evidence.mjs';
import { discomfortVerdict, validateCoaching } from '../analysis/coaching-contract.mjs';
import { assembleGeneratedReport, coachingGenerationSpec } from './intelligence.mjs';
import { createHash } from 'node:crypto';
import { assembleEnrichment, enrichmentRequest, ENRICHMENT_INSTRUCTIONS, ENRICHMENT_VERSION, recordedEnrichment } from '../analysis/report-enrichment.mjs';
import { OPENROUTER_DISCLOSURE } from '../prototypes/analysis-consent.js';
import { CloudError } from './supabase.mjs';

const root = 'https://openrouter.ai/api/v1';
const model = 'baidu/ernie-5.5-flash-preview:free';
const provider = 'baidu';
const policy = { only: [provider], allow_fallbacks: false, require_parameters: true,
  max_price: { prompt: 0, completion: 0, request: 0 } };
const zero = value => value === 0 || typeof value === 'string' && /^0+(?:\.0+)?$/.test(value);
const routeCache = new WeakMap();

const ernieRoute = { model, provider, reasoning: { effort: 'low', exclude: true } };
export const trainingRoutes = [
  { model: 'nvidia/nemotron-3.5-super-vl:free', provider: 'nvidia', providerName: 'Nvidia' },
  { model: 'particle-ai/particle-1:free', provider: 'particle-ai/us', providerName: 'Particle AI' },
  { ...ernieRoute, providerName: 'Baidu' }
];
const trainingBudgetMs = 255000;
const attemptBudgetMs = 150000;


async function eligibleRoute(fetcher, signal, route = ernieRoute) {
  const { model, provider, reasoning } = route;
  if (!routeCache.has(fetcher)) routeCache.set(fetcher, new Map());
  const cache = routeCache.get(fetcher);
  const key = model + '/' + provider;
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.available;
  const response = await fetcher(root + '/models/' + model + '/endpoints', { redirect: 'error', signal });
  if (!response.ok) {
    if (response.status === 404 || response.status === 410)
      cache.set(key, { available: false, expires: Date.now() + 300000 });
    return false;
  }
  const endpoints = (await response.json()).data?.endpoints;
  const available = Array.isArray(endpoints) && endpoints.some(({ tag, pricing, supported_parameters, native_tools }) =>
    tag === provider && !native_tools?.length && supported_parameters?.includes('structured_outputs') &&
    (!reasoning || supported_parameters?.includes('reasoning')) && zero(pricing?.prompt) && zero(pricing?.completion) &&
    Object.entries(pricing).every(([field, price]) => field === 'discount' || zero(price)));
  cache.set(key, { available, expires: Date.now() + 300000 });
  return available;
}

async function select(task, key, fetcher, allowed) {
  const signal = AbortSignal.timeout(8000);
  if (!await eligibleRoute(fetcher, signal) || !await allowed() || signal.aborted) return null;
  const schema = { type: 'object', additionalProperties: false, required: ['observation', 'action'], properties: {
    observation: { type: 'string', enum: ['skip', ...task.cards.map(card => card.id)] },
    action: { type: 'string', enum: ['', ...new Set(task.cards.flatMap(card => Object.keys(card.actions)))] }
  } };
  const response = await fetcher(root + '/chat/completions', {
    method: 'POST', redirect: 'error', signal,
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body: JSON.stringify({ model, provider: policy, reasoning: { effort: 'low', exclude: true }, max_tokens: 1200,
      messages: [
        { role: 'system', content: ENRICHMENT_INSTRUCTIONS +
          ' First address any material recovery-coverage gap. Return only JSON matching ' + JSON.stringify(schema) },
        { role: 'user', content: JSON.stringify({ ...task.input, cards: task.cards.toReversed() }) }
      ],
      response_format: { type: 'json_schema', json_schema: { name: 'fitness_report', strict: true, schema } }
    })
  });
  if (!response.ok) return null;
  const result = await response.json();
  const choice = result.choices?.[0];
  if (result.error || result.provider !== 'Baidu' || result.model !== model || !zero(result.usage?.cost) ||
      choice?.error || choice?.finish_reason !== 'stop') return null;
  const selection = JSON.parse(choice.message.content);
  assembleEnrichment(selection, task);
  return selection;
}

const coachingFailure = {
  400: 'OpenRouter rejected the request format or model options.',
  401: 'OpenRouter rejected the selected API key. It may be invalid or revoked.',
  402: 'The selected key has insufficient credits or a spending limit.',
  403: 'The selected key or its account policy blocked this model.',
  404: 'The configured free model or provider route is unavailable.',
  502: 'The model provider returned an upstream error.',
  503: 'The free model is temporarily overloaded.'
};
async function coachingHttpError(response) {
  if (response.status !== 429) return { error: coachingFailure[response.status] || 'OpenRouter could not complete this request.', keyLimited: [401, 402].includes(response.status) };
  const payload = await response.json().catch(() => null);
  const error = payload?.error;
  if (error?.metadata?.provider_name) return { error: 'The free model provider limited this request.' };
  if (/daily|per.day/i.test(String(error?.message ?? '')))
    return { error: 'OpenRouter reported that the selected key reached its daily free request limit.', keyLimited: true };
  return { error: 'OpenRouter rate limited this request.' };
}

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

export function coachingPayload(pack, route = trainingRoutes[0], { uncapped = false } = {}) {
  const { model, provider, reasoning } = route;
  const [, , compact] = coachingViews(pack);
  const { runCoverage, requestCoverage, recovery, ...content } = compact.content;
  const facts = content.facts.filter(fact => !/^recovery\.\w+\.d\d+\./.test(fact.id));
  const view = { ...compact, content: { ...content, facts } };
  const { input, schema } = coachingGenerationSpec(view, { includeNote: false });
  const verdictSchema = { ...schema, required: ['verdict'], properties: { verdict: schema.properties.verdict } };
  const instruction = 'You are the runner’s coach. Return one verdict. Start with the decision that changes their next run. In two short sentences, cite one or two useful measurements and explain why they support that decision. Give one specific cue the runner can use mid-run. Use only the supplied facts. Bind every number to its exact {fact.id} placeholder with no added units. Set signalFactId to the primary supporting fact. Make the headline a short decision without faster, slower or quicker. Use a separate nonempty explanation and nextAction. Use an absolute paceDifference for the amount and the signed paceChange as the signal. Never describe a pace change as a fitness gain. From splits alone, describe the change and offer a repeatable pacing experiment. Do not infer why the pace changed, how hard the athlete was trying, or whether the opening effort was too high. Use actual check-ins for reported effort. Treat a single run as one observation and wearable recovery as imperfect context. Avoid readiness scores, diagnoses, or invented targets.';
  const payload = { model, provider: { ...policy, only: [provider] }, ...(!uncapped ? { max_tokens: 8192 } : {}),
    ...(reasoning ? { reasoning } : {}),
    messages: [
      { role: 'system', content: instruction },
      { role: 'user', content: JSON.stringify(input) }
    ],
    response_format: { type: 'json_schema', json_schema: { name: 'training_coaching_brief', strict: true, schema: verdictSchema } }
  };
  return { view, payload };
}

export async function coach(pack, key, fetcher, allowed, route = trainingRoutes[0], timeout = attemptBudgetMs, options) {
  const { model, provider, providerName } = route;
  const { view, payload } = coachingPayload(pack, route, options);
  const attempt = { model, inputTokens: null, outputTokens: null, elapsedMs: null, httpStatus: null };
  const failed = error => ({ attempt: { ...attempt, error } });
  const started = performance.now();
  const signal = AbortSignal.timeout(timeout);
  try {
    if (!await eligibleRoute(fetcher, AbortSignal.any([signal, AbortSignal.timeout(5000)]), route)) return failed('This free coaching route is unavailable.');
    if (!await allowed()) return failed('Training sharing changed while preparing the request.');
    const sent = performance.now();
    let response;
    try {
      response = await fetcher(root + '/chat/completions', {
        method: 'POST', redirect: 'error', signal,
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      });
      attempt.httpStatus = response.status;
      if (!response.ok) {
        if (response.status === 404 || response.status === 410)
          routeCache.get(fetcher)?.set(model + '/' + provider, { available: false, expires: Date.now() + 300000 });
        const { error, keyLimited } = await coachingHttpError(response);
        return { keyLimited, attempt: { ...attempt, error, elapsedMs: Math.round(performance.now() - sent) } };
      }
      const result = await response.json();
      attempt.provider = typeof result.provider === 'string' ? result.provider : null;
      attempt.inputTokens = count(result.usage?.prompt_tokens);
      attempt.outputTokens = count(result.usage?.completion_tokens);
      attempt.reasoningTokens = count(result.usage?.completion_tokens_details?.reasoning_tokens);
      const choice = result.choices?.[0];
      if (result.error || choice?.error) return { attempt: { ...attempt, elapsedMs: Math.round(performance.now() - sent),
        error: 'OpenRouter reported a provider error before completing the brief.' } };
      if (result.provider !== providerName || result.model !== model || !zero(result.usage?.cost))
        return { attempt: { ...attempt, elapsedMs: Math.round(performance.now() - sent),
          error: 'OpenRouter did not confirm the expected free model and provider.' } };
      if (choice?.finish_reason !== 'stop') return { attempt: { ...attempt, elapsedMs: Math.round(performance.now() - sent),
        error: choice?.finish_reason === 'length' ? 'The model reached its output limit before completing the brief.' : 'The model stopped before completing the brief.' } };
      attempt.elapsedMs = Math.round(performance.now() - sent);
      try {
        const { verdict, ...extra } = JSON.parse(choice.message.content);
        if (Object.keys(extra).length || !/\{[\w.]+\}/.test(verdict?.explanation))
          throw new Error('A coaching decision needs a measurement in its explanation.');
        const advice = [verdict.text, verdict.explanation, verdict.nextAction].join(' ');
        if (/\b(?:proves|caused by|because you (?:started|pushed)|(?:opening|starting) (?:effort|intensity|pace) was too (?:high|hard|fast))\b/i.test(advice))
          throw new Error('The briefing infers a cause or unmeasured effort.');
        const normalize = value => String(value).trim().toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '');
        if (normalize(verdict.text) === normalize(verdict.nextAction))
          throw new Error('The next-run cue repeats the decision.');
        const report = validateCoaching(assembleGeneratedReport({ verdict, findings: [] }, view), view);
        return { attempt, report };
      } catch {
        return failed('The model response failed the evidence checks. A claim may lack a matching measurement or cite the wrong direction.');
      }
    } finally {
      attempt.elapsedMs ??= Math.round(performance.now() - sent);
    }
  } catch {
    attempt.elapsedMs ??= Math.round(performance.now() - started);
    return failed(signal.aborted ? 'OpenRouter took too long to complete the coaching request.' : 'The server could not read a response from OpenRouter. The connection or provider may be unavailable.');
  }
}

export class RecordedAnalysis {
  constructor(api, kind, context, { env = process.env, fetcher = fetch } = {}) {
    this.api = api;
    this.kind = kind;
    this.context = context;
    this.keys = [...new Set(Array.from({ length: 10 }, (_, index) =>
      env[index === 0 ? 'OPENROUTER_API_KEY' : 'OPENROUTER_API_KEY_' + (index + 1)]?.trim()).filter(Boolean))];
    this.fetcher = fetcher;
    this.disclosure = OPENROUTER_DISCLOSURE[kind];
  }
  async preference() {
    const table = this.kind === 'training' ? 'ai_preferences' : 'weight_ai_preferences';
    const [pref] = await this.api.json(`/rest/v1/${table}?owner_id=eq.${this.api.config.owner}&select=enabled,disclosure_version,revision`);
    return { enabled: pref?.disclosure_version === this.disclosure ? pref.enabled : pref?.enabled === false ? false : null,
      revision: Number(pref?.revision ?? 0), disclosureVersion: this.disclosure };
  }
  async setPreference({ enabled, disclosureVersion } = {}) {
    if (typeof enabled !== 'boolean') throw new CloudError(400, 'Choose whether to allow AI sharing.');
    if (enabled && disclosureVersion !== this.disclosure) throw new CloudError(409, 'Reload and review the current OpenRouter sharing notice.');
    const rpc = this.kind === 'training' ? 'set_ai_preference' : 'set_weight_ai_preference';
    return this.api.json('/rest/v1/rpc/' + rpc, { method: 'POST', body: { allow_analysis: enabled, disclosure: this.disclosure } });
  }
  fingerprint(hash) {
    return createHash('sha256').update(JSON.stringify([hash, this.kind === 'training' ? 'coaching-brief-v1' : ENRICHMENT_VERSION, this.kind === 'training' ? trainingRoutes[0].model : model])).digest('hex');
  }
  async status({ settings = false, summary = false } = {}) {
    const consent = await this.preference().catch(() => ({ enabled: null, revision: 0, disclosureVersion: this.disclosure }));
    const base = { consent, configured: this.keys.length > 0, job: null };
    if (settings || summary) return { ...base, review: null };
    const { pack } = await this.context();
    const task = enrichmentRequest(this.kind, pack);
    const review = { report: task.report, evidence: pack.content, mapping: pack.mapping ?? {},
      generatedAt: new Date().toISOString(), model: null, stale: false, fallback: 'recorded',
      enrichment: recordedEnrichment(task) };
    if (this.kind === 'training') {
      const blocked = !this.keys.length ? 'OpenRouter is not configured on the server.'
        : consent.enabled !== true ? 'Enable Training sharing in AI settings to get a coaching brief.'
        : discomfortVerdict(pack) ? 'The recorded discomfort check-in guides this brief.'
        : !pack.content.sessions.length ? 'Add a recorded run to get a coaching brief.' : null;
      if (!blocked) {
        try {
          const saved = await this.api.json('/rest/v1/rpc/read_openrouter_coaching', { method: 'POST',
            body: { target_key: this.fingerprint(pack.hash), consent_version: consent.revision } });
          if (saved?.report) Object.assign(review, { report: validateCoaching(saved.report, pack),
            attempt: saved.attempt, model: saved.attempt?.model, attempts: saved.attempts, generatedAt: saved.generatedAt, fallback: null, enrichment: null });
        } catch { /* The recorded brief remains usable. */ }
      }
      return { ...base, review, canEnhance: !blocked, blocked };
    }
    return { ...base, review, canEnhance: Boolean(this.keys.length && consent.enabled && task.cards.length),
      runs: pack.content.sessions?.length, recordedDays: pack.content.observations?.length };
  }
  async enhance(expectedHash) {
    const stopped = error => this.kind === 'training' ? { evidenceHash: expectedHash, attempt: { error } } : null;
    try {
      if (!this.keys.length || !/^[a-f0-9]{64}$/.test(expectedHash || '')) return null;
      const consent = await this.preference();
      if (consent.enabled !== true) return stopped('Enable Training sharing in AI settings to get a coaching brief.');
      const { pack } = await this.context();
      if (pack.hash !== expectedHash) return stopped('Your training changed while preparing the brief. Update analysis again.');
      const task = enrichmentRequest(this.kind, pack);
      if (this.kind === 'training' ? !pack.content.sessions.length || discomfortVerdict(pack) : !task.cards.length) return null;
      const args = { analysis_kind: this.kind, target_key: this.fingerprint(pack.hash), consent_version: consent.revision };
      const rpc = (name, body) => this.api.json('/rest/v1/rpc/' + name, { method: 'POST', body });
      const claim = await rpc('claim_openrouter_analysis', args);
      const allowed = async () => {
        const pref = await this.preference();
        return pref.enabled === true && pref.revision === consent.revision;
      };
      if (this.kind === 'training') {
        if (!claim?.lease || !Number.isSafeInteger(claim.slot) || claim.slot < 0)
          return stopped('The server could not reserve an OpenRouter request. Update analysis to try again.');
        const attempts = [];
        const excluded = new Set();
        const deadline = performance.now() + trainingBudgetMs;
        let slot = claim.slot;
        let result;
        routes: for (const route of trainingRoutes) {
          while (excluded.size < this.keys.length) {
            const remaining = Math.floor(deadline - performance.now());
            if (remaining < 1000 || !await allowed()) break routes;
            const index = slot % this.keys.length;
            if (!excluded.has(index)) {
              result = await coach(pack, this.keys[index], this.fetcher, allowed, route, Math.min(attemptBudgetMs, remaining));
              attempts.push(result.attempt);
              if (result.report) break routes;
              if (result.keyLimited) excluded.add(index);
              else break;
            }
            if (excluded.size === this.keys.length) break routes;
            slot = await rpc('next_openrouter_coaching_slot', { target_key: args.target_key,
              consent_version: args.consent_version, lease_id: claim.lease });
            if (!Number.isSafeInteger(slot) || slot < 0) break routes;
          }
          if (excluded.size === this.keys.length) break;
          slot = await rpc('next_openrouter_coaching_slot', { target_key: args.target_key,
            consent_version: args.consent_version, lease_id: claim.lease });
          if (!Number.isSafeInteger(slot) || slot < 0) break;
        }
        if (!await allowed()) return stopped('Training sharing changed during the request.');
        if (!result?.report) return { evidenceHash: pack.hash, attempts, attempt: result?.attempt ?? { error: 'No coaching route could complete this request.' } };
        if ((await this.context()).pack.hash !== pack.hash)
          return { evidenceHash: pack.hash, attempt: { ...result.attempt,
            error: 'Your training changed during the request. Update analysis to review the latest record.' } };
        const findings = task.report.findings.filter(finding =>
          !result.report.verdict.factIds.includes(finding.signal.factId));
        const saved = { ...result, attempts, report: { ...result.report, findings }, generatedAt: new Date().toISOString() };
        if (!await rpc('finish_openrouter_analysis', { ...args, lease_id: claim.lease, selection: saved }))
          return stopped('Another refresh or sharing change interrupted this brief.');
        return { evidenceHash: pack.hash, ...saved, model: result.attempt.model, fallback: null, enrichment: null };
      }
      let selection = claim?.selection;
      if (claim?.lease) {
        if (!Number.isSafeInteger(claim.slot) || claim.slot < 0) return null;
        selection = await select(task, this.keys[claim.slot % this.keys.length], this.fetcher, allowed);
        if (!selection || !await rpc('finish_openrouter_analysis', { ...args, lease_id: claim.lease, selection })) return null;
      }
      if (!selection || !await allowed()) return null;
      const enrichment = assembleEnrichment(selection, task);
      return enrichment ? { evidenceHash: pack.hash, model, enrichment } : null;
    } catch {
      return stopped('The server could not complete the coaching brief. The recorded brief is still available.');
    }
  }
}
