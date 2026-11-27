import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { privateHandler } from '../cloud/handler.mjs';
import { localDay } from '../cloud/journal.mjs';
import { syntheticCoachingFixture } from '../scripts/synthetic-coaching.mjs';

const owner = '11111111-1111-4111-8111-111111111111';
const migrations = ['20261107_training_intelligence.sql', '20261108_weight_intelligence.sql',
  '20261110_goals_and_model_routes.sql', '20261111_coaching_recovery.sql', '20261112_whole_training_disclosure.sql',
  '20261112120000_gemini_key_rotation.sql', '20261113190000_durable_training_jobs.sql',
  '20261113210000_training_default_gemini.sql', '20261114120000_remove_weight_insight_caps.sql',
  '20261118120000_analysis_model_fallbacks.sql', '20261119120000_training_recovery_consent.sql',
  '20261127120000_openrouter_analysis.sql', '20261127130000_openrouter_rotate_each_call.sql',
  '20261127140000_openrouter_coaching_brief.sql', '20261127150000_openrouter_coaching_retry.sql'];

test('Update Analysis rotates directly through configured keys on every explicit refresh', async () => {
  const keys = Array.from({ length: 10 }, (_, i) => 'fixture-key-' + (i + 1));
  const env = { FITNESS_CLOUD_ENABLED: '1', ...Object.fromEntries(keys.map((key, i) => ['OPENROUTER_API_KEY' + (i ? '_' + (i + 1) : ''), key])) };
  const db = new PGlite();
  const config = { owner, origin: 'https://fitness.example.test' };
  const library = syntheticCoachingFixture({ anchor: localDay(), recoveryEvery: 4 });
  let requests = 0, scenario = '';
  const rpcFields = {
    set_ai_preference: ['allow_analysis', 'disclosure'],
    next_openrouter_coaching_slot: ['target_key', 'consent_version', 'lease_id'],
    read_openrouter_coaching: ['target_key', 'consent_version'],
    claim_openrouter_analysis: ['analysis_kind', 'target_key', 'consent_version'],
    finish_openrouter_analysis: ['analysis_kind', 'target_key', 'consent_version', 'lease_id', 'selection']
  };
  const api = {
    config,
    request: async path => {
      assert.equal(path, '/rest/v1/rpc/journal_snapshot');
      return Response.json({ timezone: 'Australia/Sydney', revision: 0, weights: [], sessions: [], imports: [] });
    },
    json: async (path, options) => {
      if (path.startsWith('/rest/v1/rpc/')) {
        const name = path.split('/').at(-1), fields = rpcFields[name];
        const args = fields.map(field => options.body[field]);
        return (await db.query(`select public.${name}(${args.map((_, i) => '$' + (i + 1)).join(',')}) as value`, args)).rows[0].value;
      }
      if (path.startsWith('/rest/v1/ai_preferences?')) return (await db.query('select enabled,disclosure_version,revision from ai_preferences')).rows;
      if (path.startsWith('/rest/v1/fitness_profiles?')) return [{ timezone: 'Australia/Sydney' }];
      return [];
    }
  };
  let retryCount=0;
  const analysisFetcher = async (url, options) => {
    assert.ok(!url.endsWith('/key'), 'configured keys are sent directly without account metadata checks');
    if (url.endsWith('/endpoints')) return Response.json({ data: { endpoints: [
      ...['nvidia', 'particle-ai/us', 'baidu'].map(tag => ({
        tag, pricing: { prompt: '0', completion: '0' }, supported_parameters: ['structured_outputs','reasoning','temperature']
      }))
    ] } });
    const slot = requests++;
    const request = JSON.parse(options.body);
    const retry = request.messages.length === 4;
    if(retry)retryCount++;
    assert.equal(options.headers.authorization, 'Bearer ' + keys[(slot - retryCount) % keys.length]);
    if (retry) {
      assert.deepEqual(request.messages.at(-2),{role:'assistant',content:'{}'});
      assert.match(request.messages.at(-1).content,/failed validation/);
    }
    const primary = request.model === 'nvidia/nemotron-3.5-super-vl:free';
    if (!['fallback','invalid'].includes(scenario) || slot < 4) assert.ok(primary);
    if(primary)assert.deepEqual(request.reasoning,{max_tokens:retry?1500:2500});
    assert.deepEqual(request.provider.max_price, { prompt: 0, completion: 0, request: 0 });
    assert.doesNotMatch(JSON.stringify(request), /garminRecovery|coordinates|2026-\d\d-\d\d/);
    assert.equal(request.temperature, 0.3);
    assert.equal(request.response_format.json_schema.strict, true);
    if(scenario==='invalid'&&primary)return Response.json({provider:'Nvidia',model:request.model,usage:{cost:0},choices:[{finish_reason:'stop',message:{content:'{}'}}]});
    if (scenario === 'quota' || scenario === 'fallback' && slot === 2)
      return Response.json({ error: { message: 'Daily free quota reached' } }, { status: 429 });
    if (scenario === 'fallback' && primary)
      return Response.json({ error: { metadata: { provider_name: 'Nvidia' } } }, { status: 429 });
    return Response.json({ provider: primary ? 'Nvidia' : 'Particle AI', model: request.model, usage: { cost: 0, prompt_tokens: 1200, completion_tokens: 240 }, choices: [{
      finish_reason: 'stop', message: { content: JSON.stringify({
        headline: 'Repeat a familiar loop',
        explanation: 'Your recent run covers {s01.distanceM}. Use that distance for a repeatable comparison.',
        nextAction: 'Repeat a familiar loop and note how your opening effort compares.',
        cue: 'If you cannot speak a full sentence at halfway, ease off.',
        signalFactId: 's01.distanceM',
        evidenceFactIds: ['s01.distanceM','s01.daysAgo'],
        findings: []
      }) }
    }] });
  };
  const route = async (name, { method = 'GET', body, enrich = false } = {}) => {
    const response = { setHeader() {}, end(value) { this.body = JSON.parse(value); } };
    await privateHandler({ method, body, url: '/api/private?route=' + name + (enrich ? '&enrich=1' : ''),
      headers: { origin: config.origin } }, response, name,
    { env, configReader: () => config, auth: async () => api, libraryFactory: () => ({ read: async () => library }), analysisFetcher });
    assert.equal(response.statusCode, 200, JSON.stringify(response.body));
    return response.body;
  };
  const asOwner = () => db.exec(`set role authenticated;select set_config('request.jwt.claim.sub','${owner}',false)`);
  try {
    await db.exec(`create role authenticated;create role anon;create schema auth;
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema auth to authenticated,anon;
      create table fitness_owners(owner_id uuid primary key);insert into fitness_owners values('${owner}');`);
    for (const file of migrations) await db.exec(await readFile(new URL('../supabase/migrations/' + file, import.meta.url), 'utf8'));
    await asOwner();
    const initial = await route('ai-review', { method: 'POST' });
    assert.ok(initial.review.report.verdict);
    assert.equal(initial.canEnhance, false);
    await route('ai-consent', { method: 'POST', body: { enabled: true, disclosureVersion: 'openrouter-training-v2' } });
    const updated = await route('ai-review', { method: 'POST' });
    assert.equal(updated.review.fallback, 'recorded');
    assert.equal(updated.canEnhance, true);
    assert.equal(requests, 0);
    const body = { evidenceHash: updated.review.report.evidenceHash };
    const added = await route('ai-review', { method: 'POST', enrich: true, body });
    assert.ok(added?.report, added?.attempt?.error);
    assert.equal(added.attempt.httpStatus, 200);
    assert.ok(added.attempt.inputTokens > 0);
    assert.ok(added.attempt.outputTokens > 0);
    assert.deepEqual((await route('ai-review')).review.report, added.report);
    const second = await route('ai-review', { method: 'POST', enrich: true, body });
    assert.ok(second?.report, second?.attempt?.error);
    assert.equal(requests, 2);
    scenario = 'fallback';
    const recovered = await route('ai-review', { method: 'POST', enrich: true, body });
    assert.deepEqual(recovered.attempts.map(a => a.httpStatus), [429, 429, 200]);
    assert.equal(recovered.model, 'particle-ai/particle-1:free');
    assert.equal((await route('ai-review')).review.model, recovered.model);
    assert.equal(requests, 5);
    scenario = 'quota';
    const failure = await route('ai-review', { method: 'POST', enrich: true, body });
    assert.equal(failure.attempt.httpStatus, 429);
    assert.equal(failure.attempts.length, keys.length);
    assert.match(failure.attempt.error, /daily free request limit/);
    assert.deepEqual((await route('ai-review')).review.report, recovered.report);
    assert.equal(requests, 15);
    scenario='invalid';
    const invalid=await route('ai-review',{method:'POST',enrich:true,body});
    assert.equal(invalid.fallback,null);
    assert.equal(invalid.model,'particle-ai/particle-1:free');
    assert.deepEqual(invalid.attempts.map(a=>a.model),['nvidia/nemotron-3.5-super-vl:free','particle-ai/particle-1:free']);
    assert.equal(requests,18);
    const other = '22222222-2222-4222-8222-222222222222';
    await db.exec(`reset role;insert into fitness_owners values('${other}');set role authenticated;
      select set_config('request.jwt.claim.sub','${other}',false)`);
    await db.query("select set_ai_preference(true,'openrouter-training-v2')");
    const otherClaim = await api.json('/rest/v1/rpc/claim_openrouter_analysis', { body: {
      analysis_kind: 'training', consent_version: 1, target_key: body.evidenceHash
    } });
    assert.equal(otherClaim.slot, requests-1);
    await asOwner();
    const stolenLease = await api.json('/rest/v1/rpc/next_openrouter_coaching_slot', { body: {
      target_key: body.evidenceHash, consent_version: 1, lease_id: otherClaim.lease
    } });
    assert.equal(stolenLease, null);
    await db.query("select set_ai_preference(false,'openrouter-training-v2')");
    const weight = await route('weight-ai', { method: 'POST' });
    assert.equal(weight.report.focus, 'coverage');
    assert.equal(weight.canEnhance, false);

    // Exercise the real client action against the same private handler.
    const originals = { fetch: globalThis.fetch, location: globalThis.location, addEventListener: globalThis.addEventListener };
    try {
      globalThis.location = { origin: config.origin };
      globalThis.addEventListener = () => {};
      let refreshed;
      const didRender = new Promise(resolve => { refreshed = resolve; });
      globalThis.fetch = async (url, options) => {
        const value = await route('ai-review', { method: options.method });
        return Response.json(value);
      };
      let click;
      const root = {
        classList: { add() {} }, isConnected: true,
        set innerHTML(markup) {
          if (markup.includes('Enable Training sharing in AI settings to get a coaching brief.')) refreshed(markup);
        },
        querySelectorAll: selector => selector==='[data-ai]'?[{ dataset: { ai: 'generate' }, addEventListener: (_, callback) => { click = callback; } }]:[]
      };
      const { mountCoaching } = await import('../prototypes/coaching.js');
      await mountCoaching(root);
      assert.equal(typeof click, 'function');
      click();
      const markup = await Promise.race([didRender, new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error('The Update Analysis button did not render a refreshed report')), 5000);
        timer.unref();
      })]);
      assert.match(markup, /Enable Training sharing in AI settings to get a coaching brief.*?<\/p>/s);
      assert.match(markup, /Supporting evidence/);
      assert.match(markup, /Log how each run felt for more useful analysis\.<\/p><button[^>]*>Update analysis<\/button>/);
      assert.doesNotMatch(markup, /data-coaching-input="checkin"|Save check-in and update analysis/);
      assert.equal(requests, 18);
    } finally {
      Object.assign(globalThis, originals);
    }
  } finally {
    await db.close();
  }
});
