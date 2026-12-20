import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { privateHandler } from '../cloud/handler.mjs';
import { localDay } from '../cloud/journal.mjs';
import { syntheticCoachingFixture } from '../scripts/synthetic-coaching.mjs';
import { ergoModel } from '../cloud/vercel-coaching.mjs';
import { glmRoute } from '../cloud/openrouter-analysis.mjs';
import { AI_SHARING_DISCLOSURE } from '../prototypes/analysis-consent.js';

const owner = '11111111-1111-4111-8111-111111111111';
const migrations = ['20261107_training_intelligence.sql', '20261108_weight_intelligence.sql',
  '20261110_goals_and_model_routes.sql', '20261111_coaching_recovery.sql', '20261112_whole_training_disclosure.sql',
  '20261112120000_gemini_key_rotation.sql', '20261113190000_durable_training_jobs.sql',
  '20261113210000_training_default_gemini.sql', '20261114120000_remove_weight_insight_caps.sql',
  '20261118120000_analysis_model_fallbacks.sql', '20261119120000_training_recovery_consent.sql',
  '20261127120000_openrouter_analysis.sql', '20261127130000_openrouter_rotate_each_call.sql',
  '20261127140000_openrouter_coaching_brief.sql', '20261127150000_openrouter_coaching_retry.sql',
  '20261203090000_training_ergo_credits.sql', '20261216080000_workout_records.sql',
  '20261216091000_hybrid_consent.sql', '20261218120000_analysis_refresh_leases.sql',
  '20261218150000_unified_ai_sharing.sql', '20261218190000_journal_analysis_size.sql', '20261221090000_journal_refresh_context.sql'];

test('Update Analysis rotates directly through configured keys on every explicit refresh', async () => {
  const keys = Array.from({ length: 10 }, (_, i) => 'fixture-key-' + (i + 1));
  const env = { FITNESS_CLOUD_ENABLED: '1', ...Object.fromEntries(keys.map((key, i) => ['OPENROUTER_API_KEY' + (i ? '_' + (i + 1) : ''), key])) };
  const db = new PGlite();
  const config = { owner, origin: 'https://fitness.example.test' };
  const library = syntheticCoachingFixture({ anchor: localDay(), recoveryEvery: 4 });
  const today = Date.parse(localDay()+'T12:00:00Z');
  let requests = 0, scenario = '', weights = [], beforeWeightResponse, recentWeightFindings;
  const rpcFields = {
    set_ai_preference: ['allow_analysis', 'disclosure'],
    next_openrouter_coaching_slot: ['target_key', 'consent_version', 'lease_id'],
    read_openrouter_coaching: ['target_key', 'consent_version'],
    read_openrouter_weight: ['target_key', 'consent_version'],
    reserve_training_ergo_credits: ['target_key', 'consent_version', 'lease_id', 'available_usd', 'maximum_usd'],
    claim_openrouter_analysis: ['analysis_kind', 'target_key', 'consent_version'],
    finish_openrouter_analysis: ['analysis_kind', 'target_key', 'consent_version', 'lease_id', 'selection']
  };
  const api = {
    config,
    request: async path => {
      assert.equal(path, '/rest/v1/rpc/journal_snapshot');
      return Response.json({ timezone: 'Australia/Sydney', revision: 0, weights, sessions: [], imports: [] });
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
  let retryCount=0, ergoPosts=0, ergoReads=0, receiptReads=0, unspentSlots=0;
  const decision = {
    headline: 'Repeat a familiar loop',
    explanation: 'Your recent run covers {s01.distanceM}. Use that distance for a repeatable comparison.',
    nextAction: 'Repeat a familiar loop and note how your opening effort compares.',
    cue: 'If you cannot speak a full sentence at halfway, ease off.',
    signalFactId: 's01.distanceM', evidenceFactIds: ['s01.distanceM','s01.daysAgo'], findings: []
  };
  const analysisFetcher = async (url, options) => {
    if (url.startsWith('https://vercel.com/')) {
      assert.equal(options.headers, undefined);
      return new Response(`<h2 id="providers">Providers</h2><table><thead><tr><th>Provider</th></tr></thead></table>
        <table><tbody><tr><td><a href="/ai-gateway/models/providers/bedrock">Bedrock</a></td>
        <td><span aria-label="Free Credit: ${scenario === 'removed' ? 'No' : 'Yes'}"></span></td></tr>
        <tr><td><a href="/ai-gateway/models/providers/morph">Morph</a></td><td aria-label="Free Credit: Yes"></td></tr></tbody></table>`);
    }
    if (url.startsWith('https://ai-gateway.vercel.sh/')) {
      assert.equal(options.headers.authorization, 'Bearer inert-gateway-key');
      if (url.endsWith('/models?include_availability')) {
        ergoReads++;
        if (scenario === 'revoked') return new Response(null, { status: 401 });
        return Response.json({ request_context_availability: { http: { status: 'available' } },
          evaluation_context: { credential_mode: 'runtime_default', request_constraints: 'default_only' },
          data: [{ id: ergoModel, model_eligibility: { status: scenario === 'uncertain' ? 'unknown' : 'eligible', evaluated_runtime: 'http' } }] });
      }
      if (url.endsWith('/credits')) return Response.json({ balance: scenario === 'exhausted' ? '0' : '5', token_pass: null });
      if (url.endsWith('/endpoints')) return Response.json({ data: { id: ergoModel, endpoints: [{
        provider_name: 'bedrock', status: 0, context_length: 1048576, max_completion_tokens: 131072,
        pricing: { prompt: '0.000001', completion: '0.000003',
          ...(scenario === 'price' ? { completion_tiers: [{ min: 100000, cost: '1' }] } : {}) },
        supported_parameters: ['reasoning', 'structured_outputs', 'max_tokens']
      }] } });
      if (url.includes('/generation?')) {
        if (++receiptReads === 1) return new Response(null, { status: 404 });
        return Response.json({ data: { id: 'gen_mock123', model: ergoModel, provider_name: 'bedrock',
          is_byok: false, tokens_prompt: 116, tokens_completion: 5, native_tokens_reasoning: 60, total_cost: 0.000311 } });
      }
      assert.ok(url.endsWith('/chat/completions'));
      ergoPosts++;
      if (scenario === 'vercel-rate-limit') return new Response(null, { status: 429 });
      if (scenario === 'vercel-timeout') throw new DOMException('Timed out', 'TimeoutError');
      const payload = JSON.parse(options.body);
      assert.deepEqual(payload.providerOptions, { gateway: { only: ['bedrock'] } });
      assert.equal(payload.response_format.json_schema.strict, true);
      assert.equal(payload.max_tokens, 12288);
      assert.doesNotMatch(options.body, /garminRecovery|coordinates|2026-\d\d-\d\d/);
      const journal = payload.response_format.json_schema.name === 'journal_insight';
      const draft = journal ? (scenario === 'weight-invalid' ? {} : {
        angle: 'persistence', headline: 'The recent readings move together', interpretation: 'The newest readings sit below those at the start of the record.',
        evidenceFactIds: ['recent.weeklyRate'], lesson: null
      }) : scenario === 'vercel-invalid' ? {} : decision;
      return Response.json({ id: 'gen_mock123', model: ergoModel, choices: [{ finish_reason: 'stop',
        message: { content: JSON.stringify(draft) } }] });
    }
    assert.ok(!url.endsWith('/key'), 'configured keys are sent directly without account metadata checks');
    if (url.endsWith('/endpoints')) return Response.json({ data: { endpoints: [
      { tag: glmRoute.provider, pricing: { prompt: '0', completion: '0' }, supported_parameters: ['structured_outputs','reasoning','temperature'] }
    ] } });
    const request = JSON.parse(options.body);
    if(request.response_format.json_schema.name==='journal_insight'){
      if (scenario === 'weight-limited') return new Response(null,{status:429});
      assert.equal(request.model,glmRoute.model);
      assert.equal(request.provider.data_collection,'deny');
      assert.doesNotMatch(options.body,/private note|\d{4}-\d\d-\d\d/);
      await beforeWeightResponse?.();
      const journalInput=JSON.parse(request.messages[1].content);
      const readingId=journalInput.draft?.evidenceFactIds[0]??(journalInput.observations.at(-1)[0]+'.scale');
      recentWeightFindings=journalInput.recentFindings;
      const selection={angle:scenario==='weight-new-evidence'?'reference':'pace',
        headline:scenario==='weight-new-evidence'?'A new reference after the new reading':'Your recent readings have a recognisable pace',
        interpretation:'Your latest recorded measurement was {'+readingId+'}. It follows a series of lower readings.',
        evidenceFactIds:[readingId,'recent.weeklyRate'],
        lesson:{title:'Direction across comparable readings',body:'A sequence in the same direction is easier to interpret than an isolated change.',source:null}};
      const content=JSON.stringify(scenario==='weight-invalid'?{...selection,interpretation:'Your fat fell by 9 kg.'}:selection);
      return Response.json({model:glmRoute.model,provider:glmRoute.providerName,usage:{cost:0},
        choices:[{finish_reason:'stop',message:{content}}]});
    }
    const slot = requests++;
    const retry = request.messages.length === 4;
    if(retry)retryCount++;
    assert.equal(options.headers.authorization, 'Bearer ' + keys[(slot - retryCount + unspentSlots) % keys.length]);
    if (retry) {
      assert.deepEqual(request.messages.at(-2),{role:'assistant',content:'{}'});
      assert.match(request.messages.at(-1).content,/failed validation/);
    }
    assert.equal(request.model,glmRoute.model);
    assert.deepEqual(request.reasoning,glmRoute.reasoning);
    assert.deepEqual(request.provider.max_price, { prompt: 0, completion: 0, request: 0 });
    assert.equal(request.provider.data_collection,'deny');
    assert.doesNotMatch(JSON.stringify(request), /garminRecovery|coordinates|2026-\d\d-\d\d/);
    assert.equal(request.temperature, 0.3);
    assert.equal(request.response_format.json_schema.strict, true);
    if(scenario==='invalid'&&!retry)return Response.json({provider:glmRoute.providerName,model:request.model,usage:{cost:0},choices:[{finish_reason:'stop',message:{content:'{}'}}]});
    if (scenario === 'quota' || scenario === 'rotate' && slot === 2)
      return Response.json({ error: { message: 'Daily free quota reached' } }, { status: 429 });
    return Response.json({ provider: glmRoute.providerName, model: request.model, usage: { cost: 0, prompt_tokens: 1200, completion_tokens: 240 }, choices: [{
      finish_reason: 'stop', message: { content: JSON.stringify(decision) }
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
    await db.exec(`create role authenticated;create role anon;create schema auth;create schema storage;create schema cron;
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      create function cron.schedule(text,text,text) returns int language sql as $$select 1$$;
      create table storage.objects(bucket_id text,name text,created_at timestamptz);
      create table training_worker_config(singleton boolean,origin text);
      grant usage on schema auth to authenticated,anon;
      create table fitness_owners(owner_id uuid primary key);insert into fitness_owners values('${owner}');`);
    for (const file of migrations) await db.exec(await readFile(new URL('../supabase/migrations/' + file, import.meta.url), 'utf8'));
    await asOwner();
    const initial = await route('ai-review', { method: 'POST' });
    assert.ok(initial.review.report.verdict);
    assert.equal(initial.canEnhance, false);
    const setSharing=enabled=>route('ai-consent',{method:'POST',body:{enabled,disclosureVersion:AI_SHARING_DISCLOSURE}});
    const firstChoice=await setSharing(true);
    assert.deepEqual(await setSharing(true),firstChoice,'repeated saves preserve the active consent revision');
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
    scenario = 'rotate';
    const recovered = await route('ai-review', { method: 'POST', enrich: true, body });
    assert.deepEqual(recovered.attempts.map(a => a.httpStatus), [429, 200]);
    assert.equal(recovered.model, glmRoute.model);
    assert.equal((await route('ai-review')).review.model, recovered.model);
    assert.equal(requests, 4);
    scenario = 'quota';
    const failure = await route('ai-review', { method: 'POST', enrich: true, body });
    assert.equal(failure.attempt.httpStatus, 429);
    assert.equal(failure.attempts.length, keys.length);
    assert.match(failure.attempt.error, /daily free request limit/);
    assert.deepEqual((await route('ai-review')).review.report, recovered.report);
    assert.equal(requests, 14);
    scenario='invalid';
    const invalid=await route('ai-review',{method:'POST',enrich:true,body});
    assert.equal(invalid.fallback,null);
    assert.equal(invalid.model,glmRoute.model);
    assert.deepEqual(invalid.attempts.map(a=>a.model),[glmRoute.model]);
    assert.equal(requests,16);
    const other = '22222222-2222-4222-8222-222222222222';
    await db.exec(`reset role;insert into fitness_owners values('${other}');set role authenticated;
      select set_config('request.jwt.claim.sub','${other}',false)`);
    await db.query('select set_ai_preference(true,$1)',[AI_SHARING_DISCLOSURE]);
    const otherClaim = await api.json('/rest/v1/rpc/claim_openrouter_analysis', { body: {
      analysis_kind: 'training', consent_version: 1, target_key: body.evidenceHash
    } });
    assert.equal(otherClaim.slot, requests-1);
    await asOwner();
    const stolenLease = await api.json('/rest/v1/rpc/next_openrouter_coaching_slot', { body: {
      target_key: body.evidenceHash, consent_version: 1, lease_id: otherClaim.lease
    } });
    assert.equal(stolenLease, null);
    unspentSlots++;
    await setSharing(false);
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
          if (markup.includes('Allow AI data sharing in Account to get a coaching brief.')) refreshed(markup);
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
      assert.match(markup, /Allow AI data sharing in Account to get a coaching brief.*?<\/p>/s);
      assert.match(markup, /Supporting evidence/);
      assert.match(markup, /Manage AI data sharing in Account\.<\/p><button[^>]*>Update analysis<\/button>/);
      assert.doesNotMatch(markup, /data-coaching-input="checkin"|Save check-in and update analysis/);
      assert.equal(requests, 16);
    } finally {
      Object.assign(globalThis, originals);
    }
    scenario = '';
    env.AI_GATEWAY_API_KEY = 'inert-gateway-key';
    env.FITNESS_VERCEL_FREE_GATEWAY_VERIFIED = '1';
    await db.exec(`reset role;update ai_preferences set enabled=true,disclosure_version='openrouter-training-v3' where owner_id='${owner}';`);
    await asOwner();
    assert.equal((await route('ai-consent')).needsReview,true);
    assert.equal((await route('ai-consent')).enabled,false);
    await route('ai-review', { method: 'POST', enrich: true, body });
    assert.equal(ergoReads, 0, 'Previous disclosures cannot authorise a provider request');
    await setSharing(true);
    for (const [condition, reason] of [['removed', /free-credit eligibility/], ['exhausted', /cannot cover/],
      ['price', /current prices/], ['revoked', /401/], ['uncertain', /team/]]) {
      scenario = condition;
      const refresh = await route('ai-review', { method: 'POST', enrich: true, body });
      assert.match(refresh.attempts[0].error, reason);
      assert.equal(refresh.model, glmRoute.model);
      assert.equal(ergoPosts, 0);
    }
    const beforeErgo = requests;
    scenario = '';
    const ergo = await route('ai-review', { method: 'POST', enrich: true, body });
    unspentSlots++;
    assert.equal(ergo.model, ergoModel);
    assert.equal(ergo.attempt.creditCostUsd, 0.000311);
    assert.equal(ergo.attempt.reasoningTokens, 60);
    assert.equal(ergo.attempt.outputTokens, 65);
    assert.deepEqual((await route('ai-review')).review.report, ergo.report);
    assert.equal(requests, beforeErgo);
    // A different member's new lease sees the existing account-wide hold.
    await db.exec(`select set_config('request.jwt.claim.sub','${other}',false)`);
    await db.query("select finish_openrouter_analysis('training',$1,1,$2,null)",[body.evidenceHash,otherClaim.lease]);
    const lease = (await db.query("select claim_openrouter_analysis('training',$1,1) as claim", [body.evidenceHash])).rows[0].claim.lease;
    unspentSlots++;
    const reserved = (await db.query('select reserve_training_ergo_credits($1,1,$2,0.05,0.05) as reserved', [body.evidenceHash, lease])).rows[0].reserved;
    assert.equal(reserved, false);
    await asOwner();
    // Ergo's successful claim advances the shared sequence without calling OpenRouter.
    for (const [condition, reason] of [['vercel-rate-limit', /429/], ['vercel-timeout', /timed out/], ['vercel-invalid', /invalid coaching brief/]]) {
      scenario = condition;
      const refresh = await route('ai-review', { method: 'POST', enrich: true, body });
      assert.match(refresh.attempts[0].error, reason);
      assert.equal(refresh.model, glmRoute.model);
    }
    assert.equal(ergoPosts, 4);

    for(const name of Object.keys(env).filter(name=>name.startsWith('OPENROUTER_API_KEY')))delete env[name];
    scenario='';
    assert.equal((await route('ai-review')).canEnhance,true);
    assert.equal((await route('ai-review',{method:'POST',enrich:true,body})).model,ergoModel);
    env.OPENROUTER_API_KEY=keys[0];

    weights=Array.from({length:12},(_,index)=>({entry_key:String(index),source:'manual',revision:1,data:{
      dateKey:new Date(today-index*2*86400000).toISOString().slice(0,10),kg:76+index*.15,note:'private note',deletedAt:null
    }}));
    const refreshWeight=()=>route('weight-ai',{method:'POST',enrich:true,body:{evidenceHash:weightHash}});
    const weightHash=(await route('weight-ai')).review.report.evidenceHash;
    assert.equal((await route('weight-ai')).canEnhance,true,'the same opt-in unlocks Journal');
    await assert.rejects(db.query("select set_weight_ai_preference(true,'openrouter-weight-v1')"),/permission denied/);
    const liftManifest=async()=>(await db.query('select lift_manifest() as value')).rows[0].value;
    assert.equal((await liftManifest()).sharing,true);
    const entry={id:'synthetic',hash:'a'.repeat(64),value:{exercises:[]},input:[],signature:'b'.repeat(64)};
    await db.query('select sync_lift_records($1,1)',[JSON.stringify([entry])]);
    assert.equal((await liftManifest()).pending,1);
    let entered, resume;
    const inProvider=new Promise(resolve=>{entered=resolve;});
    const paused=new Promise(resolve=>{resume=resolve;});
    beforeWeightResponse=async()=>{entered();await paused;};
    const weightInFlight=refreshWeight();
    await inProvider;
    try{assert.match((await refreshWeight()).attempt.error,/already running/);}finally{resume();}
    const savedWeight=await weightInFlight;
    beforeWeightResponse=undefined;
    assert.equal(savedWeight.model,glmRoute.model);
    assert.match(savedWeight.insight.headline,/recognisable pace/);
    const restored=(await route('weight-ai')).review;
    assert.equal(restored.generatedAt,savedWeight.generatedAt);
    assert.deepEqual(restored.insight,savedWeight.insight);
    scenario='weight-invalid';
    assert.match((await refreshWeight()).attempt.error,/could not complete/);
    assert.equal((await route('weight-ai')).review.generatedAt,savedWeight.generatedAt);
    scenario='weight-limited';
    assert.equal((await refreshWeight()).model,ergoModel);
    assert.equal((await route('weight-ai')).review.model,ergoModel);
    scenario='weight-new-evidence';
    weights[0].data.kg=75.9;
    const changedWeightHash=(await route('weight-ai')).review.report.evidenceHash;
    assert.equal((await route('weight-ai',{method:'POST',enrich:true,body:{evidenceHash:changedWeightHash}})).model,glmRoute.model);
    assert.deepEqual(recentWeightFindings.map(finding=>finding.headline),[
      'The recent readings move together','Your recent readings have a recognisable pace'
    ]);
    assert.match((await route('weight-ai',{method:'POST',enrich:true,body:{evidenceHash:changedWeightHash}})).attempt.error,/could not complete/);
    scenario='';
    beforeWeightResponse=()=>setSharing(false);
    assert.match((await route('weight-ai',{method:'POST',enrich:true,body:{evidenceHash:changedWeightHash}})).attempt.error,/sharing change/);
    assert.equal((await route('weight-ai')).review.model,null);
    assert.equal((await route('weight-ai')).canEnhance,false);
    assert.equal((await route('ai-review')).canEnhance,false);
    assert.equal((await liftManifest()).sharing,false);
    assert.equal((await liftManifest()).pending,0);
  } finally {
    await db.close();
  }
});
