import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { coachingEvidence } from '../analysis/coaching-evidence.mjs';
import { coach, trainingRoutes } from '../cloud/openrouter-analysis.mjs';
import { localDay } from '../cloud/journal.mjs';

const options = process.argv.slice(2);
const catalog = 'https://openrouter.ai/api/v1/models';
const zero = value => value === 0 || typeof value === 'string' && /^0+(?:\.0+)?$/.test(value);
const free = pricing => zero(pricing?.prompt) && zero(pricing?.completion) &&
  Object.entries(pricing).every(([field, value]) => field === 'discount' || zero(value));

async function listCandidates() {
  const response = await fetch(catalog, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw Error('Model catalog unavailable');
  const { data } = await response.json();
  const models = data.filter(model => model.id.endsWith(':free') && free(model.pricing) &&
    model.architecture?.output_modalities?.includes('text') &&
    model.supported_parameters?.includes('structured_outputs'));
  for (const model of models) {
    const res = await fetch(catalog + '/' + model.id + '/endpoints', { signal: AbortSignal.timeout(15000) });
    if (!res.ok) continue;
    const endpoints = (await res.json()).data?.endpoints ?? [];
    for (const endpoint of endpoints.filter(entry => free(entry.pricing) &&
      !entry.native_tools?.length && entry.supported_parameters?.includes('structured_outputs'))) {
      console.log(JSON.stringify({ model: model.id, provider: endpoint.tag, providerName: endpoint.provider_name,
        listed: trainingRoutes.some(route => route.model === model.id && route.provider === endpoint.tag) }));
    }
  }
}

function readOwnerLibrary() {
  const owner = process.env.FITNESS_OWNER_ID;
  const ref = readFileSync('supabase/.temp/project-ref', 'utf8').trim();
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(owner) ||
      new URL(process.env.SUPABASE_URL).hostname !== ref + '.supabase.co')
    throw Error('The configured owner and linked Supabase project must match.');
  const file = '.coaching-review-' + process.pid + '.sql';
  try {
    writeFileSync(file, `select state - 'originals' as library from public.fitness_libraries where owner_id='${owner}'::uuid`, { flag: 'wx' });
    const args = ['--yes', 'supabase', 'db', 'query', '--remote', '--read-only', '--file', file];
    const result = process.platform === 'win32'
      ? spawnSync('cmd.exe', ['/d', '/c', 'npx.cmd', ...args], { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 })
      : spawnSync('npx', args, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
    if (result.status !== 0) throw Error('Read-only Supabase query failed.');
    const library = JSON.parse(result.stdout.slice(result.stdout.indexOf('{'))).rows[0]?.library;
    if (!library) throw Error('No stored library for the configured owner.');
    return library;
  } finally { rmSync(file, { force: true }); }
}

async function benchmark() {
  const keys = [...new Set(Array.from({ length: 10 }, (_, index) =>
    process.env[index ? 'OPENROUTER_API_KEY_' + (index + 1) : 'OPENROUTER_API_KEY']?.trim()).filter(Boolean))];
  const modelId = options.find(arg => arg.startsWith('--model='))?.slice(8);
  const provider = options.find(arg => arg.startsWith('--provider='))?.slice(11);
  const providerName = options.find(arg => arg.startsWith('--provider-name='))?.slice(16);
  const routes = modelId ? [{ model: modelId, provider, providerName }] : trainingRoutes.slice(0, 2);
  if (!routes.every(route => /^[a-z0-9.-]+\/[a-z0-9.-]+:free$/.test(route.model) && route.provider && route.providerName))
    throw Error('Benchmark requires a free model, exact provider tag and reported provider name.');
  if (keys.length < routes.length) throw Error('Provide enough distinct keys for the selected routes.');
  const pack = coachingEvidence(readOwnerLibrary(), { anchor: localDay(), strengthEntries: [], includeRecovery: true, decisionEvidence: true });
  if (!pack.content.sessions.length) throw Error('No eligible recorded runs.');
  const offset = Number(options.find(arg => arg.startsWith('--start-slot='))?.slice(13) ?? 1) - 1;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= keys.length) throw Error('Invalid starting key slot.');
  console.log(JSON.stringify({ storedRuns: pack.content.sessions.length, distinctKeys: keys.length }));
  const results = await Promise.all(routes.map(async (route, index) => {
    const slot = (offset + index) % keys.length;
    const result = await coach(pack, keys[slot], fetch, async () => true, route);
    console.log(JSON.stringify({ slot: slot + 1, ...result.attempt, accepted: Boolean(result.report) }));
    if (result.report && options.includes('--show-brief')) {
      const { text, explanation, nextAction, factIds } = result.report.verdict;
      const facts = pack.content.facts.filter(fact => factIds.includes(fact.id))
        .map(({ id, label, value, unit }) => ({ id, label, value, unit }));
      console.log(JSON.stringify({ model: route.model, text, explanation, nextAction, facts }));
    }
    return Boolean(result.report);
  }));
  if (results.some(result => !result)) process.exitCode = 1;
}

try {
  if (options.includes('--benchmark-owner')) await benchmark();
  else await listCandidates();
} catch (error) {
  console.error(error instanceof SyntaxError ? 'The response could not be decoded.' : error.message);
  process.exitCode = 1;
}
