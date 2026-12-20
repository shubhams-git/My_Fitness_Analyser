import { COACHING_DECISION_PROMPT_VERSION, decisionPrompt, decisionReport, coachingResponseSchema, normalizeDecisionDraft, providerEvidence, recordedDecision, salvageDecisionFindings, validateDecision } from '../analysis/coaching-decision.mjs';
import { createHash } from 'node:crypto';
import { availableJournalAngles, availableJournalLessonSources, checkJournalVariation, journalInsight, journalDraftSchema, journalPrompt, recentJournalFindings,
  validateJournalDraft, JOURNAL_CACHE_VERSION, JOURNAL_INSIGHT_VERSION } from '../analysis/journal-insight.mjs';
import { AI_SHARING_DISCLOSURE } from '../prototypes/analysis-consent.js';
import { CloudError } from './supabase.mjs';
import { requestErgo } from './vercel-coaching.mjs';

const root = 'https://openrouter.ai/api/v1';
export const freeProvider = route => ({ only: [route.provider], allow_fallbacks: false, require_parameters: true,
  data_collection: 'deny', max_price: { prompt: 0, completion: 0, request: 0 } });
const zero = value => value === 0 || typeof value === 'string' && /^0+(?:\.0+)?$/.test(value);
const routeCache = new WeakMap();

export const glmRoute = { model: 'z-ai/glm-5.3:free', provider: 'decart/fp4', providerName: 'Decart',
  reasoning: { effort: 'low', exclude: true } };
export const trainingRoutes = [glmRoute];
// Keep previously validated briefs readable after changing inference routes.
const coachingCacheVersion = ['coaching-decision-v9', 'nvidia/nemotron-3.5-super-vl:free'];
const hasTraining = ({ sessions, trainingPlan, otherWorkouts }) =>
  Boolean(sessions.length || trainingPlan?.week?.length || trainingPlan?.recent?.length || otherWorkouts?.length);
const trainingBudgetMs = 110000;
const attemptBudgetMs = 45000;


export async function eligibleRoute(fetcher, signal, route = glmRoute) {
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

export function freeCompletion(result, route) {
  const choice = result?.choices?.[0];
  return !result?.error && !choice?.error && choice?.finish_reason === 'stop' &&
    result.model === route.model && typeof result.provider === 'string' &&
    result.provider.toLowerCase() === route.providerName.toLowerCase() && zero(result.usage?.cost) &&
    typeof choice.message?.content === 'string' ? choice.message.content : null;
}

export function journalPayload(task, route = glmRoute) {
  const evidence = {
    observationColumns: ['reference', 'daysBeforeLatest', 'scaleKg', 'smoothedKg'],
    observations: task.observations,
    facts: task.facts.filter(fact => !fact.id.startsWith('reading.')),
    availableAngles: availableJournalAngles(task.recentFindings),
    availableLessonSources: availableJournalLessonSources(task.recentFindings),
    ...(task.recentFindings?.length ? { recentFindings: task.recentFindings } : {})
  };
  return { model: route.model, provider: freeProvider(route), ...(route.reasoning ? {reasoning:route.reasoning} : {}), max_tokens: 1536,
    messages: [
      { role: 'system', content: journalPrompt },
      { role: 'user', content: JSON.stringify(evidence) }
    ],
    response_format: { type: 'json_schema', json_schema: { name: 'journal_insight', strict: true, schema: journalDraftSchema(task.recentFindings) } }
  };
}

export function decodeJournal(content, task) {
  const selection = JSON.parse(content);
  if (!Object.hasOwn(selection,'lesson')) throw Error('Return headline, interpretation, evidenceFactIds and lesson.');
  const insight = validateJournalDraft(selection, task);
  checkJournalVariation(selection, task.recentFindings);
  if (task.observations.length >= 4 && !insight.factIds.some(id =>
    /^(recent\.|journal\.|latest\.gap$)/.test(id) || /^reading\.\d+\./.test(id) && !id.startsWith(task.observations.at(-1)[0] + '.')
  )) throw Error('Use an earlier reading or a calculated comparison to go beyond the latest dot and chart direction.');
  const newLesson = insight.lesson && (selection.lesson.source === null ||
    availableJournalLessonSources(task.recentFindings).includes(selection.lesson.source));
  return { angle: selection.angle, headline: insight.headline,
    interpretation: insight.interpretation, evidenceFactIds: selection.evidenceFactIds, lesson: newLesson ? selection.lesson : null };
}

async function draftJournal(task, key, fetcher, allowed, signal) {
  if (!await eligibleRoute(fetcher, AbortSignal.any([signal, AbortSignal.timeout(5000)])))
    return { error: 'The free Journal model is unavailable.' };
  const payload = journalPayload(task);
  for (let index = 0; index < 2; index++) {
    if (!await allowed() || signal.aborted) break;
    const response = await fetcher(root + '/chat/completions', {
      method: 'POST', redirect: 'error', signal,
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!response.ok) return coachingHttpError(response);
    const content = freeCompletion(await response.json(), glmRoute);
    if (content === null) break;
    try {
      return { selection: decodeJournal(content, task) };
    } catch (error) {
      let draft;
      try { draft = JSON.parse(content); } catch { /* Repair remains possible without a parsed draft. */ }
      payload.messages.push({ role: 'user', content: JSON.stringify({ draft, revision: error.message }) });
    }
  }
  return { error: 'The model did not return a valid weight insight.' };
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
  const { model, reasoning } = route;
  const { input, facts } = providerEvidence(pack.content);
  const payload = { model, provider: freeProvider(route), temperature: 0.3,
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
  const { model } = route;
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
      if (choice?.finish_reason !== 'stop') return failed('The model stopped before completing the brief.');
      const draft = freeCompletion(result, route);
      if (draft === null) return failed('OpenRouter did not confirm the expected free model, provider and response.');
      try {
        let decoded;
        rejectedDraft = typeof draft === 'string' && draft.length <= 12000 ? draft : undefined;
        try { decoded = JSON.parse(draft); }
        catch { throw new Error('Return a single valid JSON object.'); }
        const normalized = normalizeDecisionDraft(decoded, facts);
        let decision;
        try { decision = validateDecision(normalized, facts, pack.content.coachingDecision); }
        catch (error) {
          decision = salvageDecisionFindings(normalized, facts, pack.content.coachingDecision);
          if (!decision) throw error;
          attempt.omittedFindings = normalized.findings.length - decision.findings.length;
        }
        attempt.elapsedMs = Math.round(performance.now() - started);
        return { attempt, decision, report: decisionReport(decision, pack.hash, facts) };
      } catch (error) {
        correction = 'The response failed validation: ' + error.message + ' Use the original record to correct the issue and keep the useful parts of the recommendation.';
      }
    }
    return { ...failed(correction), validationFailed: true };
  } catch {
    return failed(signal.aborted ? 'OpenRouter took too long to complete the coaching request.' :
      'The server could not read a response from OpenRouter.');
  }
}

export async function aiSharing(api) {
  const [pref] = await api.json(`/rest/v1/ai_preferences?owner_id=eq.${api.config.owner}&select=enabled,disclosure_version,revision`);
  return {
    enabled: pref?.enabled === true && pref.disclosure_version === AI_SHARING_DISCLOSURE,
    revision: Number(pref?.revision ?? 0), disclosureVersion: AI_SHARING_DISCLOSURE,
    needsReview: Boolean(pref?.enabled && pref.disclosure_version !== AI_SHARING_DISCLOSURE)
  };
}

export async function setAiSharing(api, { enabled, disclosureVersion } = {}) {
  if (typeof enabled !== 'boolean') throw new CloudError(400, 'Choose whether to allow AI sharing.');
  if (disclosureVersion !== AI_SHARING_DISCLOSURE)
    throw new CloudError(409, 'Reload Account and review the current AI sharing notice.');
  return api.json('/rest/v1/rpc/set_ai_preference', { method: 'POST', body: { allow_analysis: enabled, disclosure: disclosureVersion } });
}

export class RecordedAnalysis {
  constructor(api, kind, context, { env = process.env, fetcher = fetch } = {}) {
    this.api = api;
    this.kind = kind;
    this.context = context;
    this.keys = openRouterKeys(env);
    this.fetcher = fetcher;
    if (env.FITNESS_VERCEL_FREE_GATEWAY_VERIFIED === '1')
      this.ergoKey = env.AI_GATEWAY_API_KEY?.trim();
  }
  preference() { return aiSharing(this.api); }
  fingerprint(hash) {
    const version = this.kind === 'training' ? coachingCacheVersion : [JOURNAL_CACHE_VERSION];
    return createHash('sha256').update(JSON.stringify([hash, ...version])).digest('hex');
  }
  rpc(name, body) {
    return this.api.json('/rest/v1/rpc/' + name, { method: 'POST', body });
  }
  async status({ settings = false, summary = false, context } = {}) {
    const consent = await this.preference().catch(() => ({ enabled: false, revision: 0, disclosureVersion: AI_SHARING_DISCLOSURE }));
    const base = { consent, configured: Boolean(this.keys.length || this.ergoKey), job: null,
      ...(settings && this.kind === 'training' ? { routes: this.keys.length ? trainingRoutes.map(route => route.model) : [] } : {}),
      ...(this.kind === 'training' && this.ergoKey ? { ergoConfigured: true } : {}) };
    if (settings || summary) return { ...base, review: null };
    const { pack } = context ?? await this.context();
    const task = this.kind === 'training' ? null : journalInsight(pack);
    const review = { report: this.kind === 'training' ? recordedDecision(pack) : task.report,
      evidence: task ? { facts: task.facts } : pack.content, mapping: pack.mapping ?? {},
      generatedAt: new Date().toISOString(), model: null, stale: false, fallback: 'recorded',
      insight: task?.patterns[0] ?? null };
    if (this.kind === 'training') {
      const blocked = !base.configured ? 'Training AI is unavailable. Your recorded brief is up to date.'
        : consent.enabled !== true ? 'Allow AI data sharing in Account to get a coaching brief.'
        : pack.content.coachingDecision === 'pain' ? 'The recorded discomfort check-in guides this brief.'
        : !hasTraining(pack.content) ? 'Add a workout or a plan to personalise your coaching brief.' : null;
      if (consent.enabled === true && pack.content.coachingDecision !== 'pain' && hasTraining(pack.content)) {
        try {
          const saved = await this.rpc('read_openrouter_coaching',
            { target_key: this.fingerprint(pack.hash), consent_version: consent.revision });
          if (saved?.decision) {
            const { facts } = providerEvidence(pack.content);
            const decision = validateDecision(saved.decision, facts, pack.content.coachingDecision);
            Object.assign(review, { report: decisionReport(decision, pack.hash, facts),
              attempt: saved.attempt, model: saved.attempt?.model, attempts: saved.attempts,
              generatedAt: saved.generatedAt, fallback: null });
          }
        } catch { /* The recorded brief remains usable. */ }
      }
      return { ...base, review, canEnhance: !blocked, blocked, coachingSettings: pack.coachingSettings };
    }
    if (consent.enabled === true && task.canInterpret) {
      try {
        const saved = await this.rpc('read_openrouter_weight',
          { target_key: this.fingerprint(pack.hash), consent_version: consent.revision });
        if (saved?.selection) Object.assign(review, { insight: validateJournalDraft(saved.selection, task),
          model: saved.model, generatedAt: saved.generatedAt, fallback: null });
      } catch { /* The recorded insight remains usable. */ }
    }
    const blocked = !task.canInterpret ? 'Your recorded insight is up to date. More recent readings will help show a pattern.'
      : !base.configured ? 'Journal AI is unavailable. Your recorded insight is up to date.'
      : consent.enabled !== true ? 'Allow AI data sharing in Account for personalised analysis.' : null;
    return { ...base, review, canEnhance: !blocked, blocked, recordedDays: pack.content.observations?.length };
  }
  async enhance(expectedHash) {
    const subject = this.kind === 'training' ? 'training' : 'weight';
    const stopped = error => ({ evidenceHash: expectedHash, attempt: { error } });
    let leaseArgs, published = false;
    try {
      if (!/^[a-f0-9]{64}$/.test(expectedHash || '')) throw new CloudError(400, 'Refresh the analysis from your record.');
      const consent = await this.preference();
      const useErgo = this.ergoKey && consent.enabled;
      if (consent.enabled !== true) return stopped('Allow AI data sharing in Account first.');
      if (!this.keys.length && !useErgo) return stopped('AI analysis is currently unavailable.');
      const { pack } = await this.context();
      if (pack.hash !== expectedHash) return stopped('Your ' + subject + ' record changed. Try the update again.');
      const task = this.kind === 'training' ? null : journalInsight(pack);
      if (this.kind === 'training' ? !hasTraining(pack.content) || pack.content.coachingDecision === 'pain' : !task.canInterpret) return null;
      const args = { analysis_kind: this.kind, target_key: this.fingerprint(pack.hash), consent_version: consent.revision };
      const claim = await this.rpc('claim_openrouter_analysis', args);
      if (claim?.busy) return stopped('An analysis is already running. The result will be available when it finishes.');
      if (!claim?.lease || !Number.isSafeInteger(claim.slot) || claim.slot < 0)
        return stopped('The server could not start an analysis. Try again.');
      leaseArgs = { ...args, lease_id: claim.lease };
      const allowed = async () => {
        const pref = await this.preference();
        return pref.enabled === true && pref.revision === consent.revision;
      };
      const nextSlot = () => this.rpc('next_openrouter_coaching_slot', {
        target_key: args.target_key, consent_version: args.consent_version, lease_id: claim.lease
      });
      const sameEvidence = async () => (await this.context()).pack.hash === pack.hash;
      const reserveErgo = (available, maximum) => this.rpc('reserve_training_ergo_credits', { target_key: args.target_key,
        consent_version: args.consent_version, lease_id: claim.lease, available_usd: available, maximum_usd: maximum });
      if (this.kind === 'training') {
        const attempts = [];
        const deadline = performance.now() + trainingBudgetMs;
        let slot = claim.slot;
        let result;
        if (useErgo) {
          const { payload, facts } = coachingPayload(pack);
          const { attempt, content } = await requestErgo({ key: this.ergoKey, billingVerified: true, fetcher: this.fetcher,
            allowed, messages: payload.messages, responseFormat: payload.response_format, maxTokens: 12288, reasoning: 'low',
            reserve: reserveErgo });
          attempts.push(attempt);
          if (content !== undefined) {
            try {
              const draft = normalizeDecisionDraft(JSON.parse(content), facts);
              const decision = salvageDecisionFindings(draft, facts, pack.content.coachingDecision);
              if (!decision) throw Error('Invalid coaching recommendation');
              result = { attempt, decision, report: decisionReport(decision, pack.hash, facts) };
            } catch { attempt.error = 'Vercel Ergo returned an invalid coaching brief.'; }
          }
        }
        const triedSlots = new Set();
        while (!result?.report && triedSlots.size < this.keys.length) {
          const remaining = Math.floor(deadline - performance.now());
          if (remaining < 1000 || !Number.isSafeInteger(slot) || slot < 0) break;
          const index = slot % this.keys.length;
          if (triedSlots.has(index)) break;
          triedSlots.add(index);
          result = await coach(pack, this.keys[index], this.fetcher, allowed, glmRoute, Math.min(attemptBudgetMs, remaining));
          attempts.push(result.attempt);
          if (!result.keyLimited || triedSlots.size === this.keys.length) break;
          slot = await nextSlot();
        }
        if (!await allowed()) return stopped('Training sharing changed during the request.');
        if (!result?.report) return { evidenceHash: pack.hash, attempts,
          attempt: attempts.at(-1) ?? { error: 'The coaching service is temporarily unavailable.' } };
        if (!await sameEvidence()) return stopped('Your training changed during the request. Update analysis again.');
        const { attempt, decision, report } = result;
        const saved = { attempt, decision, attempts, promptVersion: COACHING_DECISION_PROMPT_VERSION, generatedAt: new Date().toISOString() };
        published = await this.rpc('finish_openrouter_analysis', { ...leaseArgs, selection: saved });
        if (!published)
          return stopped('Another refresh or sharing change interrupted this brief.');
        return { evidenceHash: pack.hash, attempt, attempts, report, generatedAt: saved.generatedAt, model: attempt.model, fallback: null, enrichment: null };
      }
      let selection, model = glmRoute.model;
      const previous = claim.previousJournal ?? await this.rpc('read_openrouter_weight',
        { target_key: args.target_key, consent_version: consent.revision }).catch(() => null);
      task.recentFindings = recentJournalFindings(previous);
      if (this.keys.length) {
        const draft = await draftJournal(task, this.keys[claim.slot % this.keys.length], this.fetcher, allowed,
          AbortSignal.timeout(36000)).catch(() => null);
        selection = draft?.selection;
      }
      if (!selection && useErgo && await allowed()) {
        const payload = journalPayload(task);
        const { attempt, content } = await requestErgo({ key: this.ergoKey, billingVerified: true,
          fetcher: this.fetcher, allowed, messages: payload.messages, responseFormat: payload.response_format,
          maxTokens: 12288, reasoning: 'low', reserve: reserveErgo });
        if (content !== undefined) {
          try { selection = decodeJournal(content, task); model = attempt.model; }
          catch { /* Keep the existing insight if the draft cannot be grounded. */ }
        }
      }
      if (!await allowed()) return stopped('AI data sharing changed during the request.');
      if (!selection) return stopped('Journal AI could not complete the update. Your weight insight is still available.');
      if (!await sameEvidence()) return stopped('Your weight record changed during the request. Update your insight again.');
      const saved = { selection, model, promptVersion: JOURNAL_INSIGHT_VERSION, generatedAt: new Date().toISOString(),
        recentFindings: task.recentFindings.slice(0, 2) };
      published = await this.rpc('finish_openrouter_analysis', { ...leaseArgs, selection: saved });
      if (!published) return stopped('Another refresh or sharing change interrupted this insight.');
      return { evidenceHash: pack.hash, model: saved.model, generatedAt: saved.generatedAt,
        fallback: null, insight: validateJournalDraft(selection, task) };
    } catch (error) {
      if (error instanceof CloudError && error.status === 400) throw error;
      return stopped('The analysis could not complete. Your recorded data is still available.');
    } finally {
      if (leaseArgs && !published)
        await this.rpc('finish_openrouter_analysis', { ...leaseArgs, selection: null }).catch(() => {});
    }
  }
}

export function openRouterKeys(env) {
  return [...new Set(Array.from({ length: 10 }, (_, index) =>
    env[index ? 'OPENROUTER_API_KEY_' + (index + 1) : 'OPENROUTER_API_KEY']?.trim()).filter(Boolean))];
}
