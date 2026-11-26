// Synthetic evaluation only. No hosted route or member record is used.
import Ajv from 'ajv';
import { pathToFileURL } from 'node:url';
import { comparisonCases } from './compare-report-providers.mjs';
import { hardSchemaRequest, checkProse } from './probe-cloudflare-reports.mjs';
import { assembleEnrichment, enrichmentRequest, recordedEnrichment, ENRICHMENT_INSTRUCTIONS } from '../analysis/report-enrichment.mjs';
import { extractCoaching } from '../cloud/intelligence.mjs';
import { extractWeight } from '../cloud/weight-intelligence.mjs';

const base = 'https://openrouter.ai/api/v1';
const freeId = /^[a-z0-9_.-]+\/[a-z0-9_.-]+:free$/i;
const zero = value => (typeof value === 'number' && value === 0) ||
  (typeof value === 'string' && /^0+(?:\.0+)?$/.test(value));

export function isFreeRoute(record, id = record?.id) {
  const { pricing, supported_parameters: supported } = record ?? {};
  return typeof id === 'string' && freeId.test(id) && !record?.native_tools?.length &&
    Array.isArray(supported) && supported.includes('structured_outputs') &&
    zero(pricing?.prompt) && zero(pricing?.completion) &&
    Object.entries(pricing).every(([field, price]) => field === 'discount' || zero(price));
}

export function pinnedProvider(tag, zdr = false) {
  return {
    only: [tag],
    allow_fallbacks: false,
    require_parameters: true,
    max_price: { prompt: 0, completion: 0, request: 0 },
    ...(zdr ? { zdr: true, data_collection: 'deny' } : {})
  };
}

const ajv = new Ajv();

function selector(kind, pack) {
  const task = enrichmentRequest(kind, pack);
  const schema = {
    type: 'object', required: ['observation', 'action'], additionalProperties: false,
    properties: {
      observation: { type: 'string', enum: ['skip', ...task.cards.map(card => card.id)] },
      action: { type: 'string', enum: ['', ...new Set(task.cards.flatMap(card => Object.keys(card.actions)))] }
    }
  };
  const expected = recordedEnrichment(task)?.observation ?? 'skip';
  return {
    schema, providerSchema: schema, expected,
    messages: [
      { role: 'system', content: ENRICHMENT_INSTRUCTIONS +
        ' First address any material recovery-coverage gap that limits interpreting the result. If cards is empty, return {"observation":"skip","action":""}. Required response schema: ' +
        JSON.stringify(schema) },
      { role: 'user', content: JSON.stringify({ ...task.input, cards: task.cards.toReversed() }) }
    ],
    check: value => {
      const result = assembleEnrichment(value, task);
      return { observation: result?.observation ?? 'skip', action: result?.action ?? '' };
    }
  };
}

function fullReport(kind, pack) {
  const { view, schema, body } = hardSchemaRequest(kind, pack);
  return {
    schema, providerSchema: body.response_format.json_schema.schema, messages: body.messages,
    check: value => {
      const data = { status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: JSON.stringify(value) }] }] };
      const report = checkProse(kind === 'training'
        ? extractCoaching(data, view, { compact: true })
        : extractWeight(data, view));
      if (kind === 'training' && report.findings.length !== value.findings.length) throw new Error('A finding failed the application evidence checks');
      if (value.worthKnowing.trim() && !report.worthKnowing) throw new Error('The application dropped the educational note');
      return report;
    }
  };
}

async function main() {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error('Set OPENROUTER_API_KEY locally');
  const [model, mode = 'select', filter = '.', privacy = 'synthetic', effort] = process.argv.slice(2);
  if (!model || !freeId.test(model) || !['select', 'full'].includes(mode) || !['synthetic', 'zdr'].includes(privacy) ||
      effort !== undefined && !['none', 'low'].includes(effort)) {
    throw new Error('Usage: probe-openrouter.mjs <owner/model:free> [select|full] [case-regex] [synthetic|zdr] [none|low]');
  }
  const headers = { authorization: 'Bearer ' + key, 'content-type': 'application/json' };
  const get = async route => {
    const response = await fetch(base + route, { headers, redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`OpenRouter discovery returned HTTP ${response.status}`);
    return (await response.json()).data;
  };
  const [catalog, modelEndpoints, keyInfo] = await Promise.all([
    get('/models'), get('/models/' + model + '/endpoints'), get('/key')
  ]);
  if (!catalog.some(record => record.id === model && isFreeRoute(record))) throw new Error('Model is missing or is not a verified zero-priced structured-output variant');
  const zdr = privacy === 'zdr';
  const allowedZdr = zdr ? await get('/endpoints/zdr') : [];
  const endpoints = modelEndpoints.endpoints?.filter(endpoint =>
    typeof endpoint.tag === 'string' && isFreeRoute(endpoint, model) &&
    (!effort || endpoint.supported_parameters.includes('reasoning')) &&
    (!zdr || allowedZdr.some(entry => entry.model_id === model && entry.tag === endpoint.tag && entry.safety_retention === false))
  );
  if (!endpoints?.length) throw new Error('No eligible free endpoint met the requested policy');
  const cases = comparisonCases().filter(([name]) => new RegExp(filter).test(name));
  if (!cases.length || !(keyInfo.free_model_daily_requests?.remaining >= cases.length)) throw new Error('No matching cases or insufficient confirmed free quota');
  const endpoint = endpoints[0];
  for (const [name, kind, pack] of cases) {
    const started = performance.now();
    const task = mode === 'select' ? selector(kind, pack) : fullReport(kind, pack);
    const messages = effort && mode === 'full' ? task.messages.map(message => ({
      ...message, content: message.content
        .replace('Use high reasoning effort. Quality and evidence fidelity take priority over speed.', 'Keep the report concise and verify every claim.')
        .replace('Analyze carefully at high effort.', 'Analyze the supplied evidence carefully.')
    })) : task.messages;
    const report = { name, model, mode, effort, expected: task.expected };
    try {
      const response = await fetch(base + '/chat/completions', {
        method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(mode === 'select' ? 20000 : 40000),
        body: JSON.stringify({
          model, messages, max_tokens: mode === 'select' ? 1200 : 3500,
          ...(effort ? { reasoning: { effort, exclude: true } } : {}),
          response_format: { type: 'json_schema', json_schema: { name: 'fitness_report', strict: true, schema: task.providerSchema } },
          provider: pinnedProvider(endpoint.tag, zdr)
        })
      });
      const data = await response.json();
      const choice = data.choices?.[0];
      Object.assign(report, { http: response.status, provider: data.provider, servedModel: data.model,
        cost: data.usage?.cost, finish: choice?.finish_reason, elapsedMs: Math.round(performance.now() - started),
        reasoningTokens: data.usage?.completion_tokens_details?.reasoning_tokens });
      if (!response.ok || data.error || choice?.error || choice?.finish_reason !== 'stop') {
        throw new Error(data.error?.message ?? choice?.error?.message ?? 'Incomplete provider response');
      }
      if (!zero(data.usage?.cost)) throw new Error('Response did not confirm zero cost');
      if (data.model !== model || data.provider !== endpoint.provider_name) throw new Error('Provider or model differed from the pinned route');
      const raw = choice.message?.content;
      const decoded = JSON.parse(raw);
      if (!ajv.compile(task.schema)(decoded)) throw new Error('Invalid structured response');
      try {
        report.result = task.check(decoded);
        report.status = task.expected !== undefined && report.result.observation !== task.expected ? 'different-choice' : 'pass';
      } catch (error) {
        report.raw = decoded;
        throw error;
      }
    } catch (error) {
      report.status = 'fail';
      report.problem = error.name === 'TimeoutError' ? error.name : error.message.slice(0, 260);
      report.elapsedMs ??= Math.round(performance.now() - started);
    }
    console.log(JSON.stringify(report));
    if (report.http === 429 || report.http === 402 || report.cost !== undefined && !zero(report.cost)) break;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
