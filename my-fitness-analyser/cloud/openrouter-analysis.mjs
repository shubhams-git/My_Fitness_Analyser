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
const accountCache = new WeakMap();

export async function sameAccountPool(keys, fetcher) {
  let entries = accountCache.get(fetcher);
  if (!entries) accountCache.set(fetcher, entries = new Map());
  const signal = AbortSignal.timeout(2500);
  const metadata = await Promise.all(keys.map(async key => {
    const cached = entries.get(key);
    if (cached?.expires > Date.now()) return cached;
    try {
      const res = await fetcher(root + '/key', { headers: { authorization: 'Bearer ' + key }, redirect: 'error', signal });
      if (!res.ok) return null;
      const { data } = await res.json();
      const account = data?.organization_id ? 'org:' + data.organization_id
        : data?.creator_user_id ? 'user:' + data.creator_user_id : null;
      const remaining = data?.free_model_daily_requests?.remaining;
      const entry = { account, remaining, expires: Date.now() + 15000 };
      entries.set(key, entry);
      return entry;
    } catch {
      return null;
    }
  }));
  const account = metadata[0]?.account;
  if (!account) return [];
  const sameAccount = metadata.filter(entry => entry?.account === account);
  if (!sameAccount.every(entry => Number.isSafeInteger(entry.remaining) && entry.remaining > 0)) return [];
  return keys.filter((_, slot) => metadata[slot]?.account === account);
}

async function eligibleRoute(fetcher, signal) {
  const cached = routeCache.get(fetcher);
  if (cached && cached.expires > Date.now()) return cached.available;
  const response = await fetcher(root + '/models/' + model + '/endpoints', { redirect: 'error', signal });
  if (!response.ok) return false;
  const endpoints = (await response.json()).data?.endpoints;
  const available = Array.isArray(endpoints) && endpoints.some(({ tag, pricing, supported_parameters, native_tools }) =>
    tag === provider && !native_tools?.length && supported_parameters?.includes('structured_outputs') &&
    supported_parameters?.includes('reasoning') && zero(pricing?.prompt) && zero(pricing?.completion) &&
    Object.entries(pricing).every(([field, price]) => field === 'discount' || zero(price)));
  routeCache.set(fetcher, { available, expires: Date.now() + 300000 });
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
    return createHash('sha256').update(JSON.stringify([hash, ENRICHMENT_VERSION, model])).digest('hex');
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
    return { ...base, review, canEnhance: Boolean(this.keys.length && consent.enabled && task.cards.length),
      runs: pack.content.sessions?.length, recordedDays: pack.content.observations?.length };
  }
  async enhance(expectedHash) {
    try {
      if (!this.keys.length || !/^[a-f0-9]{64}$/.test(expectedHash || '')) return null;
      const consent = await this.preference();
      if (consent.enabled !== true) return null;
      const { pack } = await this.context();
      if (pack.hash !== expectedHash) return null;
      const task = enrichmentRequest(this.kind, pack);
      if (!task.cards.length) return null;
      const args = { analysis_kind: this.kind, target_key: this.fingerprint(pack.hash), consent_version: consent.revision };
      const rpc = (name, body) => this.api.json('/rest/v1/rpc/' + name, { method: 'POST', body });
      const claim = await rpc('claim_openrouter_analysis', args);
      const allowed = async () => {
        const pref = await this.preference();
        return pref.enabled === true && pref.revision === consent.revision;
      };
      let selection = claim?.selection;
      if (claim?.lease) {
        if (!Number.isSafeInteger(claim.slot) || claim.slot < 0) return null;
        const keys = await sameAccountPool(this.keys, this.fetcher);
        if (!keys.length) return null;
        try {
          selection = await select(task, keys[claim.slot % keys.length], this.fetcher, allowed);
        } finally {
          const entries = accountCache.get(this.fetcher);
          for (const key of keys) entries?.delete(key);
        }
        if (!selection || !await rpc('finish_openrouter_analysis', { ...args, lease_id: claim.lease, selection })) return null;
      }
      if (!selection || !await allowed()) return null;
      const enrichment = assembleEnrichment(selection, task);
      return enrichment ? { evidenceHash: pack.hash, model, enrichment } : null;
    } catch {
      return null;
    }
  }
}
