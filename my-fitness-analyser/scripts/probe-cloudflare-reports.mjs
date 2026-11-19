// No application or account data is loaded. This runner sends generated fixtures only.
import { pathToFileURL } from 'node:url';
import Ajv from 'ajv';
import { comparisonCases } from './compare-report-providers.mjs';
import { coachingGenerationRequest, extractCoaching } from '../cloud/intelligence.mjs';
import { weightRequest, extractWeight } from '../cloud/weight-intelligence.mjs';
import { coachingSchema } from '../analysis/coaching-contract.mjs';
import { weightSchema } from '../analysis/weight-contract.mjs';
import { recordedEnrichment, enrichmentRequest } from '../analysis/report-enrichment.mjs';

const MODEL = '@cf/openai/gpt-oss-120b';
const schemaMarker = '\n\nReturn a JSON object matching this schema:\n';

const comparisonId = /^comparison\.([^.]+)\./;
const latestField = /\.(distanceM|durationS|paceSPerKm|effort|openingSplit|closingSplit|splitChange)$/;
const coverage = /^recovery\.(sleep|hrv)\.(recent7|previous7)\.(sleepS|sleepSDays|overnightMs|overnightMsDays)$/;
const running = /^(history\.(runs|activeDays|ratedRuns)|week\.(recent|previous)\.(runs|distance|distanceCoverage)|volume\.28d\.(recent|previous)\.(runs|distance|distanceCoverage)|goal\..*|workouts\..*)$/;

function trainingView(pack) {
  const full = pack.content;
  const latest = full.sessions[0]?.ref;
  const comparisons = full.comparisons.slice(0, 1);
  const selectedComparison = comparisons[0]?.sessionIds[0];
  const facts = full.facts.filter(({ id }) =>
    running.test(id) || coverage.test(id) ||
    id.startsWith(latest + '.') && latestField.test(id) ||
    selectedComparison && comparisonId.exec(id)?.[1] === selectedComparison
  );
  return { ...pack, content: {
    ...full, facts, comparisons,
    sessions: full.sessions.filter(session => session.ref === latest || comparisons.some(item => item.sessionIds.includes(session.ref)))
  } };
}

const reviewInstructions = [
  'Use high reasoning effort. Quality and evidence fidelity take priority over speed.',
  'Before writing, decide which facts support each claim, check the comparison window, and identify uncertainty.',
  'Output exactly one JSON object matching the schema below. Use only supplied fact IDs. Do not include Markdown or analysis.',
  'For every measured quantity in prose, use a literal {fact.id} placeholder. The app supplies the unit, so never write a unit immediately after a placeholder. Correct: "Faster by {comparison.s01.paceDifference}." Incorrect: "Faster by {comparison.s01.paceDifference} seconds per kilometre."',
  'For downward changes after a direction word, use a magnitude fact when available. For Weight, write "fell by {period.trendDifference}" or "down {recent.weeklyMagnitude}". Never put lower, below or less after a negative signed placeholder.',
  'Use different observations for the lead and every finding. If a finding would repeat the same comparison, omit it.',
  'Treat missing recovery measurements as unknown. An incomplete HRV average cannot establish fatigue, readiness, or a cause. A single weigh-in cannot establish a change in body composition.',
  'The educational note is optional. Use a concrete general measurement principle without any numbers, ratios, personal advice or medical claims. Leave it empty when unsure.',
  'Before returning, spend time checking the schema, literal fact placeholders, unit rule, direction, uncertainty and distinct findings. Return only the final JSON object.'
].join('\n');

export function hardSchemaRequest(kind, pack) {
  const view = kind === 'training' ? trainingView(pack) : pack;
  const request = kind === 'training' ? coachingGenerationRequest(view) : weightRequest(view);
  const [instructions] = request.systemInstruction.parts[0].text.split(schemaMarker);
  const schema = kind === 'training' ? coachingSchema(view, { includeNote: true }) : weightSchema(view, { includeNote: true });
  if (kind === 'training') {
    for (const field of ['schemaVersion', 'evidenceHash', 'charts']) delete schema.properties[field];
    schema.required = Object.keys(schema.properties);
    for (const claim of [schema.properties.verdict, schema.properties.findings.items]) {
      claim.properties.signalFactId = claim.properties.signal.properties.factId;
      delete claim.properties.factIds;
      delete claim.properties.signal;
      claim.required = Object.keys(claim.properties);
    }
  }
  const schemaText = JSON.stringify(schema);
  // The Workers AI grammar currently rejects uniqueItems. Apply it to the
  // original schema locally and include that exact contract in the prompt.
  const providerSchema = JSON.parse(JSON.stringify(schema, (key, value) => key === 'uniqueItems' ? undefined : value));
  const input = kind === 'training' ? JSON.stringify({
    ...Object.fromEntries(['scope', 'facts', 'comparisons', 'runCoverage', 'goalContext'].map(key => [key, view.content[key]])),
    latestRun: view.content.sessions[0]
  }) : request.contents[0].parts[0].text;
  return {
    view,
    schema,
    body: {
      model: MODEL, reasoning_effort: 'high', max_tokens: 8192,
      response_format: { type: 'json_schema', json_schema: { name: 'fitness_report', schema: providerSchema, strict: true } },
      messages: [
        { role: 'system', content: instructions + '\n\n' + reviewInstructions + '\n\nRequired JSON Schema:\n' + schemaText },
        { role: 'user', content: input + '\n\nAnalyze carefully at high effort. Verify the exact schema and the evidence rules, then return JSON only.' }
      ]
    }
  };
}

const repeatedUnit = /\{[\w.]+\}\s+(?:s\s*\/\s*km\b|kg\b|ms\b|bpm\b|spm\b|km\b|seconds?\b|minutes?\b|hours?\b|kilograms?\b|(?:per\s+)?kilomet(?:er|re)s?\b)/iu;
const reportParts = ['text', 'headline', 'explanation', 'nextAction', 'advice'];
const spelledMeasurement = /\b(?:a|one|two|three|four|five|six|seven|eight|nine|ten|few|several|hundred)\s+(?:percent|grams?|kilograms?|milligrams?|litres?|minutes?|hours?|seconds?|kilomet(?:er|re)s?)\b/iu;

export function checkProse(report) {
  const claims = report.verdict ? [report.verdict, ...report.findings] : [report];
  const signals = new Set();
  for (const claim of claims) {
    const signal = comparisonId.exec(claim.signal.factId)?.[1] ?? claim.signal.factId;
    if (signals.has(signal)) throw new Error('Repeated finding: ' + signal);
    signals.add(signal);
    if (reportParts.some(part => repeatedUnit.test(claim[part] ?? ''))) throw new Error('Unit repeated after a fact placeholder');
    if (reportParts.some(part => /\{(?:latest\.change|latest\.vsTrend|period\.trendChange|recent\.weeklyRate)\}\s+(?:lower|below|less|higher|above|more)\b|\b(?:loss|drop|decline)\s+(?:is|of)\s+\{(?:period\.trendChange|recent\.weeklyRate)\}/i.test(claim[part] ?? ''))) {
      throw new Error('Signed measurement combined with a directional word');
    }
  }
  const note = report.worthKnowing ?? '';
  if (/\p{N}/u.test(note) || spelledMeasurement.test(note)) throw new Error('Educational note contains a numerical claim');
  return report;
}

async function main() {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = process.env;
  if (!/^[0-9a-f]{32}$/i.test(account || '') || !token) throw new Error('Cloudflare configuration is incomplete');
  const endpoint = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/ai/v1/chat/completions';
  const filter = new RegExp(process.argv[2] || '.');
  for (const [name, kind, pack] of comparisonCases().filter(([name]) => filter.test(name))) {
    const { view, body, schema } = hardSchemaRequest(kind, pack);
    const started = Date.now();
    try {
      const result = await fetch(endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(180000),
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body)
      });
      const json = await result.json();
      const choice = json.choices?.[0];
      const raw = choice?.message?.content;
      const details = { name, http: result.status, elapsedMs: Date.now() - started, finish: choice?.finish_reason, usage: json.usage };
      if (!result.ok || choice?.finish_reason !== 'stop' || typeof raw !== 'string') {
        process.exitCode = 1;
        console.log(JSON.stringify({ ...details, status: 'provider-error', errors: json.errors ?? json.error }));
        continue;
      }
      try {
        const decoded = JSON.parse(raw);
        if (!new Ajv().compile(schema)(decoded)) throw new Error('Response violated the full schema');
        const wrapper = { status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: raw }] }] };
        const report = checkProse(kind === 'training' ? extractCoaching(wrapper, view, { compact: true }) : extractWeight(wrapper, view));
        if (kind === 'training' && report.findings.length !== decoded.findings.length) throw new Error('The app dropped an invalid finding');
        if (decoded.worthKnowing.trim() && !report.worthKnowing) throw new Error('The app dropped an invalid educational note');
        console.log(JSON.stringify({ ...details, status: 'validated', report, recorded: recordedEnrichment(enrichmentRequest(kind, pack))?.observation }));
      } catch (error) {
        process.exitCode = 1;
        console.log(JSON.stringify({ ...details, status: 'invalid', problem: error.message, response: raw }));
      }
    } catch (error) {
      process.exitCode = 1;
      console.log(JSON.stringify({ name, status: 'network', problem: error.name, elapsedMs: Date.now() - started }));
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
