import { decisionPrompt, decisionReport, coachingResponseSchema, normalizeDecisionDraft, providerEvidence, recordedDecision, salvageDecisionFindings, validateDecision } from '../analysis/coaching-decision.mjs';
import { createHash } from 'node:crypto';
import { assembleEnrichment, enrichmentRequest, ENRICHMENT_INSTRUCTIONS, ENRICHMENT_VERSION, recordedEnrichment } from '../analysis/report-enrichment.mjs';
import { ERGO_TRAINING_DISCLOSURE, OPENROUTER_DISCLOSURE } from '../prototypes/analysis-consent.js';
import { CloudError } from './supabase.mjs';
import { requestErgo } from './vercel-coaching.mjs';

const root = 'https://openrouter.ai/api/v1';
const model = 'baidu/ernie-5.5-flash-preview:free';
const provider = 'baidu';
const policy = { only: [provider], allow_fallbacks: false, require_parameters: true,
  max_price: { prompt: 0, completion: 0, request: 0 } };
const zero = value => value === 0 || typeof value === 'string' && /^0+(?:\.0+)?$/.test(value);
const routeCache = new WeakMap();

const ernieRoute = { model, provider, reasoning: { effort: 'low', exclude: true } };
export const trainingRoutes = [
  { model: 'nvidia/nemotron-3.5-super-vl:free', provider: 'nvidia', providerName: 'Nvidia', reasoning: { max_tokens: 2500 } },
  { model: 'meta/muse-ember-1.1:free', provider: 'meta', providerName: 'Meta' },
  { model: 'z-ai/glm-5.3:free', provider: 'decart/fp4', providerName: 'Decart' }
];
const hasTraining = ({ sessions, trainingPlan, otherWorkouts }) =>
  Boolean(sessions.length || trainingPlan?.week?.length || trainingPlan?.recent?.length || otherWorkouts?.length);
const trainingBudgetMs = 255000;
const attemptBudgetMs = 150000;


export async function eligibleRoute(fetcher, signal, route = ernieRoute) {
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
  const available = Array.isArray(endpoints) && endpoints.some(({ tag, status, pricing, supported_parameters, native_tools }) =>
    tag === provider && (status == null || status === 0) && !native_tools?.length && supported_parameters?.includes('structured_outputs') &&
    (!route.providerName || supported_parameters?.includes('temperature')) &&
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
  const { input, facts } = providerEvidence(pack.content);
  const payload = { model, provider: { ...policy, only: [provider] }, temperature: 0.3,
    ...(!uncapped ? { max_tokens: 8192 } : {}), ...(reasoning ? { reasoning } : {}),
    messages: [
      { role: 'system', content: decisionPrompt },
      { role: 'user', content: JSON.stringify(input) }
    ],
    response_format: { type: 'json_schema', json_schema: { name: 'training_coaching_brief', strict: true, schema: coachingResponseSchema(facts, pack.content.coachingDecision) } }
  };
  return { payload, facts };
}

export async function coach(pack, key, fetcher, allowed, route = trainingRoutes[0], timeout = attemptBudgetMs, options) {
  const { model, provider, providerName } = route;
  const { payload, facts } = coachingPayload(pack, route, options);
  const attempt = { model, inputTokens: null, outputTokens: null, elapsedMs: null, httpStatus: null };
  const started = performance.now();
  const signal = AbortSignal.timeout(timeout);
  const failed = error => ({ attempt: { ...attempt, error, elapsedMs: Math.round(performance.now() - started) } });
  let correction, rejectedDraft;
  try {
    if (!await eligibleRoute(fetcher, AbortSignal.any([signal, AbortSignal.timeout(5000)]), route))
      return failed('This free coaching route is unavailable.');
    for (let index = 0; index < 2; index++) {
      if (!await allowed()) return failed('Training sharing changed while preparing the request.');
      const body = correction ? { ...payload,
        ...(Number.isFinite(payload.reasoning?.max_tokens) ?
          { reasoning: { ...payload.reasoning, max_tokens: Math.min(payload.reasoning.max_tokens, 1500) } } : {}),
        messages: [...payload.messages,
        ...(rejectedDraft ? [{role:'assistant',content:rejectedDraft}] : []),
        {role:'user',content:correction}] } : payload;
      const response = await fetcher(root + '/chat/completions', {
        method: 'POST', redirect: 'error', signal,
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });
      attempt.httpStatus = response.status;
      if (!response.ok) {
        if (response.status === 404 || response.status === 410)
          routeCache.get(fetcher)?.set(model + '/' + provider, { available: false, expires: Date.now() + 300000 });
        const { error, keyLimited } = await coachingHttpError(response);
        return { ...failed(error), keyLimited };
      }
      const result = await response.json();
      attempt.provider = typeof result.provider === 'string' ? result.provider : null;
      for (const [name, tokens] of [
        ['inputTokens', result.usage?.prompt_tokens], ['outputTokens', result.usage?.completion_tokens],
        ['reasoningTokens', result.usage?.completion_tokens_details?.reasoning_tokens]
      ]) {
        const amount = count(tokens);
        if (amount !== null) attempt[name] = (attempt[name] ?? 0) + amount;
      }
      const choice = result.choices?.[0];
      if (result.error || choice?.error) return failed('OpenRouter reported a provider error.');
      if (result.provider !== providerName || result.model !== model || !zero(result.usage?.cost))
        return failed('OpenRouter did not confirm the expected free model and provider.');
      if (choice?.finish_reason !== 'stop') return failed('The model stopped before completing the brief.');
      try {
        let decoded;
        const draft = choice?.message?.content;
        rejectedDraft = typeof draft === 'string' && draft.length <= 12000 ? draft : undefined;
        try { decoded = JSON.parse(draft); }
        catch { throw new Error('Return a single valid JSON object.'); }
        const normalized = normalizeDecisionDraft(decoded, facts);
        let decision;
        try { decision = validateDecision(normalized, facts, pack.content.coachingDecision); }
        catch (error) {
          if (index === 0) throw error;
          decision = salvageDecisionFindings(normalized, facts, pack.content.coachingDecision);
          if (!decision) throw error;
          attempt.omittedFindings = normalized.findings.length - decision.findings.length;
        }
        attempt.elapsedMs = Math.round(performance.now() - started);
        return { attempt, decision, report: decisionReport(decision, pack.hash, facts) };
      } catch (error) {
        correction = 'The response failed validation: ' + error.message + ' Correct the rejected draft using the original evidence. Keep valid content and return the full corrected JSON.';
      }
    }
    return { ...failed(correction), validationFailed: true };
  } catch {
    return failed(signal.aborted ? 'OpenRouter took too long to complete the coaching request.' :
      'The server could not read a response from OpenRouter.');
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
    if (kind === 'training' && env.FITNESS_VERCEL_FREE_GATEWAY_VERIFIED === '1')
      this.ergoKey = env.AI_GATEWAY_API_KEY?.trim();
  }
  async preference() {
    const table = this.kind === 'training' ? 'ai_preferences' : 'weight_ai_preferences';
    const [pref] = await this.api.json(`/rest/v1/${table}?owner_id=eq.${this.api.config.owner}&select=enabled,disclosure_version,revision`);
    const ergoSharing = this.kind === 'training' && pref?.disclosure_version === ERGO_TRAINING_DISCLOSURE;
    return { enabled: ergoSharing || pref?.disclosure_version === this.disclosure ? pref.enabled : pref?.enabled === false ? false : null,
      revision: Number(pref?.revision ?? 0), disclosureVersion: this.ergoKey ? ERGO_TRAINING_DISCLOSURE : this.disclosure,
      ...(this.kind === 'training' ? { ergoSharing: Boolean(ergoSharing && pref.enabled),
        needsReview: Boolean(pref?.enabled && !ergoSharing && pref.disclosure_version !== this.disclosure) } : {}) };
  }
  async setPreference({ enabled, disclosureVersion } = {}) {
    if (typeof enabled !== 'boolean') throw new CloudError(400, 'Choose whether to allow AI sharing.');
    const disclosure = this.ergoKey ? ERGO_TRAINING_DISCLOSURE : this.disclosure;
    if (enabled && disclosureVersion !== disclosure) throw new CloudError(409,
      this.ergoKey ? 'Reload and review the current AI sharing notice.' : 'Reload and review the current OpenRouter sharing notice.');
    const rpc = this.kind === 'training' ? 'set_ai_preference' : 'set_weight_ai_preference';
    const saved = await this.api.json('/rest/v1/rpc/' + rpc, { method: 'POST', body: { allow_analysis: enabled, disclosure } });
    return this.kind === 'training' ? { ...saved, ergoSharing: enabled && disclosure === ERGO_TRAINING_DISCLOSURE } : saved;
  }
  fingerprint(hash) {
    return createHash('sha256').update(JSON.stringify([hash, this.kind === 'training' ? 'coaching-decision-v9' : ENRICHMENT_VERSION, this.kind === 'training' ? trainingRoutes[0].model : model])).digest('hex');
  }
  async status({ settings = false, summary = false } = {}) {
    const consent = await this.preference().catch(() => ({ enabled: null, revision: 0, disclosureVersion: this.disclosure }));
    const base = { consent, configured: this.keys.length > 0, job: null,
      ...(settings && this.kind === 'training' ? { routes: trainingRoutes.map(route => route.model) } : {}),
      ...(this.kind === 'training' && this.ergoKey ? { ergoConfigured: true } : {}) };
    if (settings || summary) return { ...base, review: null };
    const { pack } = await this.context();
    const task = this.kind === 'training' ? null : enrichmentRequest(this.kind, pack);
    const review = { report: this.kind === 'training' ? recordedDecision(pack) : task.report, evidence: pack.content, mapping: pack.mapping ?? {},
      generatedAt: new Date().toISOString(), model: null, stale: false, fallback: 'recorded',
      enrichment: task ? recordedEnrichment(task) : null };
    if (this.kind === 'training') {
      const blocked = !this.keys.length ? 'OpenRouter is not configured on the server.'
        : consent.enabled !== true ? 'Enable Training sharing in AI settings to get a coaching brief.'
        : pack.content.coachingDecision === 'pain' ? 'The recorded discomfort check-in guides this brief.'
        : !hasTraining(pack.content) ? 'Add a workout or a plan to personalise your coaching brief.' : null;
      if (!blocked) {
        try {
          const saved = await this.api.json('/rest/v1/rpc/read_openrouter_coaching', { method: 'POST',
            body: { target_key: this.fingerprint(pack.hash), consent_version: consent.revision } });
          if (saved?.decision) {
            const { facts } = providerEvidence(pack.content);
            const decision = validateDecision(saved.decision, facts, pack.content.coachingDecision);
            Object.assign(review, { report: decisionReport(decision, pack.hash, facts),
              attempt: saved.attempt, model: saved.attempt?.model, attempts: saved.attempts,
              generatedAt: saved.generatedAt, fallback: null, enrichment: null });
          }
        } catch { /* The recorded brief remains usable. */ }
      }
      return { ...base, review, canEnhance: !blocked, blocked, coachingSettings: pack.coachingSettings };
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
      const task = this.kind === 'training' ? null : enrichmentRequest(this.kind, pack);
      if (this.kind === 'training' ? !hasTraining(pack.content) || pack.content.coachingDecision === 'pain' : !task.cards.length) return null;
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
        if (this.ergoKey && consent.ergoSharing) {
          const { payload, facts } = coachingPayload(pack);
          const { attempt, content } = await requestErgo({ key: this.ergoKey, billingVerified: true, fetcher: this.fetcher,
            allowed, messages: payload.messages, responseFormat: payload.response_format,
            reserve: (available, maximum) => rpc('reserve_training_ergo_credits', { target_key: args.target_key,
              consent_version: args.consent_version, lease_id: claim.lease, available_usd: available, maximum_usd: maximum }) });
          attempts.push(attempt);
          if (content !== undefined) {
            try {
              const decision = validateDecision(normalizeDecisionDraft(JSON.parse(content), facts), facts, pack.content.coachingDecision);
              result = { attempt, decision, report: decisionReport(decision, pack.hash, facts) };
            } catch { attempt.error = 'Vercel Ergo returned an invalid coaching brief.'; }
          }
        }
        routes: for (const route of result?.report ? [] : trainingRoutes) {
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
        if (!result?.report) return { evidenceHash: pack.hash, report: recordedDecision(pack), fallback: 'recorded', model: null, attempts, attempt: result?.attempt ?? { error: 'No coaching route could complete this request.' } };
        if ((await this.context()).pack.hash !== pack.hash)
          return { evidenceHash: pack.hash, attempt: { ...result.attempt,
            error: 'Your training changed during the request. Update analysis to review the latest record.' } };
        const { attempt, decision, report } = result;
        const saved = { attempt, decision, attempts, generatedAt: new Date().toISOString() };
        if (!await rpc('finish_openrouter_analysis', { ...args, lease_id: claim.lease, selection: saved }))
          return stopped('Another refresh or sharing change interrupted this brief.');
        return { evidenceHash: pack.hash, attempt, attempts, report, generatedAt: saved.generatedAt, model: attempt.model, fallback: null, enrichment: null };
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
