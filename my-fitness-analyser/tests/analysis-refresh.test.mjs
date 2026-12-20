import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {analysisJobRequest,analysisRefreshStatus,decodeTrainingDraft,enqueueAnalysisRefresh,runAnalysisRefresh,trainingJobEvidence} from '../cloud/analysis-refresh.mjs';
import {attemptAnalysisRoute} from '../cloud/analysis-routing.mjs';
import {AI_SHARING_DISCLOSURE} from '../prototypes/analysis-consent.js';
import {ergoModel} from '../cloud/vercel-coaching.mjs';
import {glmRoute} from '../cloud/openrouter-analysis.mjs';
import {unresolvedLiftRows} from '../cloud/lift-records.mjs';
import {privateHandler} from '../cloud/handler.mjs';

const owner='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const env={ANALYSIS_JOB_SIGNING_KEY:'ad'.repeat(32),OPENROUTER_API_KEY:'synthetic',AI_GATEWAY_API_KEY:'synthetic',
  FITNESS_VERCEL_FREE_GATEWAY_VERIFIED:'1'};
const hash='4'.repeat(64),fact={id:'history.medianRunPace',label:'Median pace',value:390,unit:'s/km'};
const draft={headline:'Keep the next run conversational',explanation:'Your median recorded pace is {history.medianRunPace}.',
  nextAction:'Start at an effort that lets you talk in full sentences.',signalFactId:fact.id,evidenceFactIds:[fact.id]};
const context={pack:{hash,mapping:{},content:{sessions:[],goalContext:{},facts:[fact],coachingDecision:'weekly'}}};
const migration=name=>readFile(new URL('../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');

test('an invalid optional field never hides valid coaching and invented core evidence still fails',()=>{
  const task={facts:[fact],decision:'weekly'};
  const optional={...draft,cue:'Use an invented cap of 140 bpm.',findings:[42],insight:{title:'Ignored',body:55}};
  assert.deepEqual(decodeTrainingDraft(JSON.stringify(optional),task),{...draft,cue:'',findings:[],insight:null});
  assert.throws(()=>decodeTrainingDraft(JSON.stringify({...draft,nextAction:'Run 50 kilometres.'}),task),{code:'evidence',field:'nextAction'});
  assert.throws(()=>decodeTrainingDraft('broken',task),{code:'schema',field:'json'});
  const evidence=trainingJobEvidence({...context.pack.content,goalContext:{event:{name:'Private event title',distanceM:10000,daysAway:7}}},{});
  assert.equal(evidence.input.goalContext.event.daysAway,7);
  assert.doesNotMatch(JSON.stringify(evidence.input),/Private event title/);
});

test('workout provider input contains only unresolved checked notation and coded neighbour evidence',()=>{
  const input=[{load:'12 db',movement:0},{load:'10',movement:0,previousKind:'per-hand'},
    {load:'? private',movement:0},{load:'2 x 12 db',movement:0},{load:'21',movement:1}];
  const value={exercises:[{sets:[{kind:'per-hand',checked:true},{kind:'external',checked:true},{kind:'unknown',checked:true},
    {kind:'unknown',checked:true},{kind:'external',checked:true}]}]};
  const rows=unresolvedLiftRows(value,input);
  assert.deepEqual(rows.map(({index,load,peerPerHand})=>({index,load,peerPerHand})),
    [{index:2,load:'10',peerPerHand:true},{index:4,load:'2 x 12 db',peerPerHand:true}]);
});

test('a Journal finding survives an invalid lesson and rejects personal body-composition claims',()=>{
  const id='latest.vsTrend',facts=[{id,value:0.4,unit:'kg'}];
  const job=analysisJobRequest('weight',{facts,observations:[['reading.1',0,72.2,71.8]]});
  const finding={angle:'smoothing',headline:'An uptick above the trend',interpretation:'The latest reading sits above the smoothed line.',
    evidenceFactIds:[id],lesson:{title:'Bad',body:'This is your muscle gain.',source:null}};
  assert.equal(job.ergoMaxTokens,6144);
  assert.equal(job.decode(JSON.stringify(finding)).lesson,null);
  const next=analysisJobRequest('weight',{facts,observations:[],recentFindings:[{...finding,lessonSource:'smoothing'}]});
  assert.throws(()=>next.decode(JSON.stringify({...finding,headline:'A higher dot above the line'})),{code:'evidence',field:'repeat'});
  const revised={...finding,angle:'variation',headline:'The latest reading and the curve diverged',
    lesson:{title:'A weighted average',body:'The trend gives past readings less influence than recent readings.',source:'smoothing'}};
  assert.equal(next.decode(JSON.stringify(revised)).lesson,null);
  assert.throws(()=>job.decode(JSON.stringify({...finding,interpretation:'This is your muscle gain.'})),{code:'evidence',field:'claim'});
});

test('provider cooldown skips the request and Retry-After is preserved without logging provider bodies',async()=>{
  const fetcher=async url=>url.endsWith('/endpoints')?Response.json({data:{endpoints:[{tag:glmRoute.provider,status:0,
    pricing:{prompt:'0',completion:'0'},supported_parameters:['temperature','reasoning','structured_outputs']}]}}):
    new Response('should never reach diagnostics',{status:429,headers:{'Retry-After':'150'}});
  const opts={payload:{max_tokens:256},decode:()=>assert.fail('no output'),env,fetcher,reserve:async()=>true};
  const skipped=await attemptAnalysisRoute('glm',{...opts,ready:async()=>false});
  assert.equal(skipped.trace.code,'cooldown');assert.equal(skipped.retrySeconds,0);
  const limited=await attemptAnalysisRoute('glm',opts);
  assert.equal(limited.trace.code,'rate-limited');assert.equal(limited.retrySeconds,150);
  assert.doesNotMatch(JSON.stringify(limited),/never reach/);
});

test('a durable job recovers without a tab, preserves a saved brief on the screenshot failure, and rejects changed evidence or consent',async()=>{
  const db=new PGlite();
  try{
    await db.exec(`create role anon;create role authenticated;create schema storage;create schema auth;create schema net;create schema cron;
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      create table fitness_owners(owner_id uuid primary key);
      insert into fitness_owners values('${owner}'),('${other}');
      create table training_worker_config(singleton boolean,origin text);
      insert into training_worker_config values(true,'https://example.test');
      create table storage.objects(bucket_id text,name text,created_at timestamptz);
      create table ai_preferences(owner_id uuid,enabled boolean,revision bigint,disclosure_version text);
      insert into ai_preferences values('${owner}',true,1,'fitness-ai-sharing-v1'),('${other}',true,1,'fitness-ai-sharing-v1');
      create function public.openrouter_consent(text,bigint) returns boolean language sql stable as $$
        select exists(select 1 from public.ai_preferences where owner_id=auth.uid() and enabled and revision=$2)$$;
      create table training_goal_versions(owner_id uuid,revision bigint,kind text);
      create table journal_heads(owner_id uuid,revision bigint);
      create table fitness_profiles(owner_id uuid,timezone text);
      create table fitness_libraries(owner_id uuid,revision bigint);
      create table garmin_live_state(owner_id uuid,revision bigint);
      create table training_zone_versions(owner_id uuid);
      create table strength_entries(owner_id uuid);
      create table activities(owner_id uuid);
      create table activity_sources(owner_id uuid);
      create table activity_segments(owner_id uuid);
      create table activity_feedback(owner_id uuid);
      create table training_ergo_credit_holds(lease uuid primary key,maximum_usd numeric,expires_at timestamptz);
      create table delivery(n serial,host text,payload jsonb);
      create function net.http_post(url text,body jsonb,timeout_milliseconds integer) returns integer
        language sql as $$insert into public.delivery(host,payload) values(url,body) returning n$$;
      create function cron.schedule(text,text,text) returns int language sql as $$select 1$$;`);
    await db.exec(await migration('20261216080000_workout_records'));
    await db.exec(await migration('20261220180000_durable_analysis_refresh'));
    await db.exec(await migration('20261220180100_lift_analysis_routing'));
    await db.exec("update analysis_refresh_policy set mode='durable',routes=array['ergo','glm'] where kind='training'");
    const query=async(name,...args)=>(await db.query(`select public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) as result`,args)).rows[0].result;
    const use=async (id,role='authenticated')=>{
      await db.exec('reset role;set role '+role);
      await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id]);
    };
    const call=(_path,{body})=>{
      const name=_path.split('/').at(-1);
      const args=name==='finish_analysis_attempt'?[body.job_id,body.worker_lease,body.route_id,body.trace,body.output,body.final_reason,body.retry_seconds]:Object.values(body);
      return query(name,...args);
    };
    const view=(id=null)=>query('analysis_refresh_view','training',id,false);
    const api={config:{owner},json:call};
    const engine={api,kind:'training',context:async()=>context,status:async()=>({consent:{enabled:true,revision:1,disclosureVersion:AI_SHARING_DISCLOSURE},
      canEnhance:true,review:{report:{evidenceHash:hash},fallback:'recorded'}})};
    const prepare=async()=>analysisRefreshStatus(engine,await view(),{env});
    const enqueue=({ticket})=>enqueueAnalysisRefresh(api,'training',{ticket,evidenceHash:hash},env);
    const route=async(method,query,body)=>{
      const origin='https://example.test';
      const response={setHeader(){},end(payload){this.body=JSON.parse(payload);}};
      await privateHandler({method,url:`/api/private?route=ai-review&${query}`,body,headers:{origin}},response,'ai-review',{
        env:{...env,VERCEL:'1'},configReader:()=>({origin}),auth:async()=>api,libraryFactory:()=>({})});
      return response;
    };
    const delivery=async()=>{
      await db.exec('reset role');
      return (await db.query('select payload from delivery order by n desc limit 1')).rows[0].payload;
    };
    const process=async(opts)=>{const payload=await delivery();await use('','anon');await runAnalysisRefresh(api,payload,{env,...opts});};

    await use(owner);
    const pending=await prepare();
    const queued=await route('POST','enrich=1',{ticket:pending.ticket,evidenceHash:hash});
    assert.equal(queued.statusCode,202);
    const first=queued.body.job;
    assert.equal(pending.review.fallback,'recorded');assert.equal(first.state,'queued');
    assert.equal((await route('GET','view=job&id='+first.jobId)).body.job.state,'queued');
    assert.equal((await enqueue(pending)).jobId,first.jobId);
    await use(other);assert.equal((await view(first.jobId)).job,null);
    await assert.rejects(enqueueAnalysisRefresh({...api,config:{owner:other}},'training',{ticket:pending.ticket,evidenceHash:hash},env),{status:400});
    await process({attempt:async(id,{payload,decode,reserve})=>{
      assert.equal(payload.max_tokens,8192);
      assert.equal(await reserve(id,4.5,0.04),true);
      return {value:decode(JSON.stringify(draft)),trace:{sent:true,model:ergoModel,code:'valid'},retrySeconds:0};
    }});
    await use(owner);
    assert.equal((await view(first.jobId)).job.state,'ready');
    assert.equal((await prepare()).review.model,ergoModel);
    await db.exec("reset role;update analysis_refresh_jobs set finished_at=now()-interval '25 seconds'");
    await use(owner);
    const second=await enqueue(await prepare());
    let inferenceCount=0,receiptCount=0;
    await process({fetcher:async url=>{
      const u=new URL(url);
      if(u.hostname==='openrouter.ai'){
        assert.ok(u.pathname.endsWith('/endpoints'),'GLM is skipped before inference');
        return Response.json({data:{endpoints:[{tag:glmRoute.provider,status:-5,pricing:{prompt:'0',completion:'0'},
          supported_parameters:['temperature','reasoning','structured_outputs']}]}});
      }
      if(u.hostname==='vercel.com')return new Response('<h2 id="providers">Providers</h2><tbody><tr><td><a href="/ai-gateway/models/providers/bedrock" aria-label="Free Credit: Yes"></a></td></tr></tbody>');
      if(u.searchParams.has('include_availability'))return Response.json({request_context_availability:{http:{status:'available'}},
        evaluation_context:{credential_mode:'runtime_default',request_constraints:'default_only'},
        data:[{id:ergoModel,model_eligibility:{status:'eligible',evaluated_runtime:'http'}}]});
      if(u.pathname.endsWith('/credits'))return Response.json({balance:'4',token_pass:null});
      if(u.pathname.endsWith('/endpoints'))return Response.json({data:{id:ergoModel,endpoints:[{provider_name:'bedrock',status:0,
        context_length:100000,max_completion_tokens:16000,pricing:{prompt:'0.000002',completion:'0.000006'},
        supported_parameters:['max_tokens','structured_outputs','reasoning']}]}});
      if(u.pathname.endsWith('/generation')){receiptCount++;return Response.json({data:{id:'gen_test',model:ergoModel,
        provider_name:'bedrock',is_byok:false,total_cost:0.023}});}
      inferenceCount++;
      return Response.json({model:ergoModel,id:'gen_test',usage:{prompt_tokens:1100,completion_tokens:1730},
        choices:[{finish_reason:'stop',message:{content:'{}'}}]});
    }});
    await use(owner);
    const failed=(await view(second.jobId)).job;
    assert.equal(failed.state,'recorded');
    assert.deepEqual(failed.attempts.map(a=>a.code),['schema','unavailable']);
    assert.deepEqual([inferenceCount,receiptCount],[1,1]);
    assert.equal((await prepare()).review.model,ergoModel);

    const stale=await prepare();
    await db.exec(`reset role;insert into fitness_libraries values('${owner}',1)`);
    await use(owner);assert.equal((await enqueue(stale)).reason,'evidence-changed');
    const final=await enqueue(await prepare());
    const recover=await delivery();
    await use('','anon');const claimed=await query('claim_analysis_refresh',recover.id,recover.capability);
    assert.ok(claimed.lease);
    await db.exec("reset role;update analysis_refresh_jobs set lease_until=now()-interval '1 second',dispatched_at=now()-interval '11 seconds' where input is not null;select dispatch_analysis_refresh()");
    const retried=await delivery();assert.notEqual(retried.capability,recover.capability);
    await use('','anon');assert.equal(await query('claim_analysis_refresh',recover.id,recover.capability),null);
    await db.exec(`reset role;update ai_preferences set enabled=false,revision=2 where owner_id='${owner}'`);
    await use('','anon');assert.equal(await query('claim_analysis_refresh',retried.id,retried.capability),null);
    await use(owner);assert.equal((await view(final.jobId)).saved,null);
    await db.exec('reset role');assert.equal((await db.query('select count(*)::int as n from analysis_refresh_jobs where input is not null')).rows[0].n,0);

    await db.exec(`update analysis_refresh_policy set mode='durable',routes=array['glm','liquid'] where kind='lift';
      delete from analysis_route_health;
      insert into lift_records(owner_id,session_key,digest,source_revision,result,status,consent,payload)
        values('${other}','synthetic','${hash}',1,'{"exercises":[]}','queued',1,'[]');select dispatch_lifts()`);
    const lift=await delivery();await use('','anon');
    const work=await query('claim_lift',lift.job,lift.nonce);
    assert.deepEqual((await query('lift_analysis_policy',lift.job,work.lease)).routes,['glm','liquid']);
    assert.equal(await query('reserve_lift_analysis',lift.job,work.lease,'ergo'),false);
    assert.equal(await query('reserve_lift_analysis',lift.job,work.lease,'glm'),true);
    assert.equal(await query('reserve_lift_analysis',lift.job,work.lease,'glm'),false);
    await db.exec("reset role;update analysis_refresh_policy set mode='recorded' where kind='lift'");
    await use('','anon');assert.equal(await query('lift_analysis_policy',lift.job,work.lease),null);
    await db.exec('reset role');
    assert.deepEqual((await db.query('select status,result,payload from lift_records')).rows[0],
      {status:'fallback',result:{exercises:[]},payload:null});
  }finally{await db.close();}
});
