import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {buildLifts,reconcile,queueLifts} from '../cloud/lift-records.mjs';
import {makeContext,scheduleRows} from '../prototypes/hybrid-plan.js';
import {joinRecords,projectHybrid} from '../cloud/hybrid.mjs';

const owner='20000000-0000-4000-8000-000000000001',other='20000000-0000-4000-8000-000000000002';
const anchor='2026-12-16', session={id:'a',title:'Bench',type:'strength',templateId:'a'};
const plan={meta:{name:'Hybrid'},goals:[{distanceKm:23,date:'2027-05-16'}],
  weeks:[{days:[{date:'2026-12-13',sessions:[{type:'run',id:'before',distanceKm:8}]},
    {date:'2026-12-15',sessions:[{type:'run',id:'t',distanceKm:4}]},
    {date:anchor,sessions:[session]},{date:'2026-12-18',sessions:[{type:'run',id:'f',distanceKm:3,optional:true}]},
    {date:'2026-12-20',sessions:[{type:'run',id:'s',distanceKm:7}]}]}],
  templates:{a:{exercises:[{exerciseId:'bench',sets:3,reps:'8-10'}]}},exercises:{bench:{name:'Bench',group:'Chest'}}};
const logs={a:{done:true,loads:{bench:'15 - 17.5 / 20 (db)'},reps:{bench:'12 10-8'},exerciseCompletion:{bench:true},notes:'PRIVATE TEXT'}};
const state={plan,logs,revision:1};
test('required goal is a weekly projection, preserves overrides, pauses, and Monday block start',()=>{
 const active={kind:'weekly-distance',target:17000,effectiveFrom:'2026-11-02',createdAt:'2026-11-03',revision:1};
 const goals=(a=active,db={})=>makeContext(state,{anchor,goalVersions:[a]},db);
 assert.equal(goals().followingPlan,false);
 assert.equal(goals(active,{firstPlan:'2026-12-10'}).goalVersions.at(-1).target,11000);
 assert.equal(goals({...active,target:null},{firstPlan:'2026-12-10'}).followingPlan,false);
 assert.equal(goals(active,{followThrough:1}).optionalM,3000);
 assert.equal(goals({...active,revision:2},{followThrough:1}).followingPlan,false);
 assert.equal(goals().blockStart,'2027-02-22');
 assert.equal(makeContext(state,{anchor:'2027-02-21'}).phase,'hybrid');
 assert.equal(makeContext(state,{anchor:'2027-02-22'}).phase,'running');
 const watch=[{date:'2026-12-15',id:'w',run:true}];
 assert.equal(scheduleRows(plan,logs,watch,anchor)[1].status,'recorded');
 assert.equal(scheduleRows(plan,logs,watch.concat(watch),anchor)[1].status,'unlogged');
 assert.equal(scheduleRows(plan,logs,watch,anchor)[3].status,'planned');
});
test('free text retains units, check state and privacy, only supported extraction is applied',()=>{
 const [row]=buildLifts(state);
 assert.deepEqual(row.value.exercises[0].sets.map(s=>[s.kg,s.reps,s.kind]),[[15,12,'per-hand'],[17.5,10,'per-hand'],[20,8,'per-hand']]);
 const changed={plan,logs:{a:{sets:{bench:['BW','body weight','50 kg assisted','2 x 12.5 db','private 10','20lb','10+5','?'].map((load,i)=>({load,reps:'8',checked:i<5}))}}}};
 const [second]=buildLifts(changed);
 assert.doesNotMatch(JSON.stringify([row,second]),/private/i);
 const result=reconcile(second.value,second.input,{rows:second.input.map((_,i)=>({kind:'per-hand',index:i+1}))});
 assert.deepEqual(result.exercises[0].sets.map(s=>s.kind),['bodyweight','bodyweight','assistance','per-hand','unknown','unknown','unknown','unknown']);
 assert.equal(result.exercises[0].sets[3].kg,12.5);
 assert.equal(result.exercises[0].sets[5].checked,false);
 const ctx=joinRecords(changed,{anchor},{analysis:{a:row}});
 const [current]=projectHybrid(ctx,{sessions:[],anchor}).history;
 assert.equal(current.status,'parsed');
 assert.equal(current.exercises[0].sets[0].kind,'bodyweight');
});
test('workout records isolate owners, deduplicate, retry, handle edits and enforce consent on claim and result',async()=>{
 const db=new PGlite();
 try{
 await db.exec(`create role anon;create role authenticated; create schema storage;create schema auth;create schema net;create schema cron;
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 create table fitness_owners(owner_id uuid primary key);
 insert into fitness_owners values('${owner}'),('${other}');
 create table training_worker_config(singleton boolean,origin text);
 insert into training_worker_config values(true,'https://example.test');
 create table storage.objects(bucket_id text,name text,created_at timestamptz);
 create table ai_preferences(owner_id uuid,enabled boolean,revision bigint,disclosure_version text);
 create table training_goal_versions(owner_id uuid,revision bigint,kind text);
 create table delivery(n serial,host text,payload jsonb);
 create function net.http_post(url text,body jsonb,timeout_milliseconds integer)
 returns integer language sql as $$insert into public.delivery(host,payload) values(url,body) returning n$$;
 create function cron.schedule(text,text,text) returns int language sql as $$select 1$$;`);
 await db.exec(await readFile(new URL('../supabase/migrations/20261216080000_workout_records.sql',import.meta.url),'utf8'));
 const rpc=async(name,...args)=>(await db.query(`select public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) as result`,args)).rows[0].result;
 const use=async id=>db.exec(`set role authenticated;set request.jwt.claim.sub='${id}'`);
 const queue=async data=>queueLifts({config:{owner},json:(path,opts)=>path.endsWith('lift_manifest')?rpc('lift_manifest'):rpc('sync_lift_records',JSON.stringify(opts.body.entries),opts.body.source_revision)},data,{OPENROUTER_API_KEY:'test'});
 const claim=async()=>{await db.exec('reset role');const {job,nonce}=(await db.query('select payload from delivery order by n desc limit 1')).rows[0].payload;
  await db.exec('set role anon');return {job,nonce,...await rpc('claim_lift',job,nonce)};};
 await use(owner);
 assert.equal(await rpc('follow_weekly_plan',1),false);
 assert.equal(await rpc('follow_weekly_plan',0),true);
 assert.deepEqual(await queue(state),{pending:0,changed:1});
 await use(other);assert.deepEqual((await rpc('hybrid_context')).analysis,{});
 await db.exec(`reset role;insert into ai_preferences values('${owner}',true,1,'training-vercel-openrouter-v2')`);
 await use(owner);assert.deepEqual(await queue(state),{pending:1,changed:1});
 assert.deepEqual(await queue(state),{pending:1,changed:0});
 const first=await claim();
 assert.equal(await rpc('claim_lift',first.job,first.nonce),null);
 assert.equal(await rpc('finish_lift',first.job,first.lease,null,null),true);
 await db.exec("reset role;update lift_records set due=now();select dispatch_lifts()");
 const retry=await claim();assert.equal(retry.tries,2);
 const next=structuredClone(state);next.revision++;next.logs.a.reps.bench='10/8/6';
 await use(owner);assert.equal((await queue(next)).changed,1);
 assert.equal((await queue(state)).changed,0);
 const revised=await claim();
 assert.equal(await rpc('finish_lift',retry.job,retry.lease,retry.value,'model'),false);
 assert.equal(await rpc('finish_lift',revised.job,revised.lease,revised.value,'model'),true);
 await use(owner);assert.equal((await queue(next)).changed,0);
 assert.equal((await rpc('hybrid_context')).analysis.a.status,'reviewed');
 assert.equal((await rpc('lift_status')).pending,0);
 await queue({...state,revision:3});const pending=await claim();
 await db.exec('reset role;update ai_preferences set enabled=false,revision=2;set role anon');
 assert.equal(await rpc('lift_allowed',pending.job,pending.lease),false);
 await assert.rejects(rpc('hybrid_context'),/permission denied/);
 }finally{await db.close();}
});

test('the extractor sends only changed rows with a coded prior unit and refuses unsupported guesses',async()=>{
 const {reviewLift}=await import('../api/lift-worker.mjs');
 const {trainingRoutes}=await import('../cloud/openrouter-analysis.mjs');
 const route=trainingRoutes[0],env={OPENROUTER_API_KEY:'synthetic'};
 const previous=buildLifts(state)[0];
 const extra=structuredClone(state);
 extra.plan.weeks[0].days.push({date:'2026-12-21',sessions:[{...session,id:'b'}]});
 extra.logs.b={sets:{bench:[{load:'10',reps:'12',checked:true},{load:'12.5 db',reps:'8',checked:true}]},notes:'private'};
 let queued,stored,payload;
 const api={config:{owner},json:async(path,{body})=>{
  switch(path.split('/').at(-1)){
   case 'lift_manifest':return {sharing:true,records:{a:[previous.hash,'reviewed']}};
   case 'sync_lift_records':assert.equal(body.entries.length,1);queued=body.entries[0];return {changed:1};
   case 'claim_lift':return {...queued,owner,tries:1,lease:other};
   case 'lift_allowed':return true;
   case 'finish_lift':stored=body;return true;
   default:throw Error(path);
  }
 }};
 await queueLifts(api,extra,env);
 assert.equal(queued.id,'b');
 const fetcher=async(url,opts)=>{
  if(url.endsWith('/endpoints'))return Response.json({data:{endpoints:[{tag:route.provider,pricing:{prompt:'0',completion:'0'},supported_parameters:['temperature','reasoning','structured_outputs']}]}});
  payload=JSON.parse(opts.body);
  return Response.json({usage:{cost:0},model:route.model,provider:route.providerName,choices:[{finish_reason:'stop',message:{content:JSON.stringify({rows:[1,2].map(index=>({index,kind:'per-hand'}))})}}]});
 };
 await reviewLift(api,{job:owner,nonce:other},{env,fetcher});
 assert.equal(payload.provider.data_collection,'deny');
 assert.equal(JSON.parse(payload.messages[1].content)[0].previousKind,'per-hand');
 assert.doesNotMatch(JSON.stringify(payload),/bench|private|2026-12|17.5/i);
 assert.equal(stored.review.exercises[0].sets[0].kind,'per-hand');
 queued.input[0].load='tampered';
 await reviewLift(api,{job:owner,nonce:other},{env,fetcher});
 assert.equal(stored.review,null);
});

test('the Training ribbon and calendar link the plan and use a single dated run check-in',async()=>{
 const {trainingHero,trainingCalendar}=await import('../prototypes/hybrid-view.js');
 const sessions=[{id:'w',date:'2026-12-15',run:true,title:'Watch run'},{id:'c',date:anchor,title:'Warm-up'}];
 const data={anchor,sessions};data.hybrid=projectHybrid(joinRecords(state,{anchor},{},true),data);
 const html=trainingHero(data,r=>'/app.html?activity='+r.id);
 assert.match(html,/Check in · 15 Dec run/);
 assert.match(html,/session=a/);
 assert.match(html,/22 Feb/);
 const day={date:anchor,day:16};
 const calendar=trainingCalendar(data,{daily:Array.from({length:16},(_,i)=>({date:'2026-12-'+String(i+1).padStart(2,'0'),day:i+1})),through:16},day,1,'December','');
 assert.match(calendar,/Warm-up/);
 assert.match(calendar,/3 of 3 sets/);
 assert.match(calendar,/2 active days/);
 data.hybrid.phase='running';assert.equal(trainingHero(data,()=>''),'');
});
