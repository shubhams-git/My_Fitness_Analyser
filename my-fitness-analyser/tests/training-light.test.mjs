import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {privateHandler} from '../cloud/handler.mjs';
import {trainingDataset} from '../prototypes/training-data.mjs';
import {localDay} from '../cloud/journal.mjs';

const owner='11111111-1111-4111-8111-111111111111';
const other='22222222-2222-4222-8222-222222222222';
const migration=name=>readFile(new URL('../supabase/migrations/'+name,import.meta.url),'utf8');
const anchor=localDay();
const run=id=>({id,title:id,date:anchor,sport:'Run',source:'Garmin Connect',
  distance:5000,timer:1800,provider:{id,detail:{activityTypeDTO:{typeKey:'running'},unused:'removed'}},
  records:[{t:0,lat:1,lon:1,hr:120},{t:1800,lat:1,lon:1,hr:120}]});
const state=id=>({schemaVersion:1,activities:{[id]:run(id)},feedback:{[id]:{complete:true,note:'private note'}},
  originals:{sample:'private original'}});

test('Training projection stays current on writes and excludes private detail and other members',async()=>{
  const db=new PGlite();
  try{
    await db.exec(`create role authenticated;create role anon;create schema auth;create schema storage;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema auth,storage to authenticated,anon;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint);
      create table storage.objects(bucket_id text,name text);
      alter table storage.objects enable row level security;
      grant select,insert on storage.objects to authenticated;
      create function storage.foldername(name text) returns text[] language sql immutable as $$select string_to_array(name,'/')$$;`);
    for(const name of ['20261105_private_library.sql','20261106_activity_evidence.sql','20261107_member_profiles_feedback.sql',
      '20261107_body_journal.sql','20261107_training_intelligence.sql','20261108_strength_journal.sql','20261108_weight_intelligence.sql','20261110_goals_and_model_routes.sql'])
      await db.exec(await migration(name));
    // The snapshot reads only the owner's existence flag from the credential table.
    await db.exec(`create table public.fitness_garmin_credentials(owner_id uuid primary key,envelope text,updated_at timestamptz default now());
      alter table public.fitness_garmin_credentials enable row level security;
      grant select on public.fitness_garmin_credentials to authenticated;
      create policy own_credential on public.fitness_garmin_credentials for select to authenticated using(owner_id=auth.uid());
      insert into auth.users values('${owner}'),('${other}');
      insert into public.fitness_owners values('${owner}'),('${other}');
      insert into public.fitness_garmin_credentials values('${owner}','private credential');`);
    await db.query('insert into fitness_libraries(owner_id,state) values($1,$2),($3,$4)',[owner,state('first'),other,state('second')]);
    await db.exec(await migration('20261127160000_training_light_snapshot.sql'));
    await db.exec(await migration('20261128100000_focused_training_writes.sql'));
    await db.exec(await migration('20261130180000_focused_garmin_writes.sql'));
    await db.exec(await migration('20261130183000_incremental_garmin_projection.sql'));
    const switchOwner=async id=>{
      await db.exec('set role authenticated');
      await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id]);
    };
    const snapshot=async()=> (await db.query('select training_light_snapshot() as value')).rows[0].value;
    await switchOwner(owner);
    const before=await snapshot();
    assert.equal(before.garminConfigured,true);
    assert.equal(before.legacy.activities.first.hasGps,true);
    assert.equal(before.legacy.activities.first.recordCount,2);
    assert.doesNotMatch(JSON.stringify(before),/private|records|second|unused/);
    await db.query('select commit_fitness_library(1,$1)',[state('updated')]);
    const after=await snapshot();
    assert.deepEqual(Object.keys(after.legacy.activities),['updated']);
    const full=trainingDataset([run('updated')],state('updated').feedback,{anchor});
    const light=trainingDataset(Object.values(after.legacy.activities),after.legacy.feedback,{anchor,light:true});
    assert.deepEqual(light.summary,full.summary);
    assert.equal(light.sessions[0].checkinComplete,true);
    const fit='fit-'+'a'.repeat(64);
    const record=state(fit);
    record.feedback[fit]={complete:false,note:'old'};
    record.coachingPreferences={intents:{[fit]:'tempo'}};
    await db.query('select commit_fitness_library(2,$1)',[record]);
    const checkin={complete:true,intent:'easy_z2',note:'only stored privately'};
    const saveSql='select save_legacy_activity_feedback($1,$2,$3) as revision';
    assert.equal((await db.query(saveSql,[fit,0,checkin])).rows[0].revision,1);
    await assert.rejects(db.query(saveSql,[fit,0,checkin]),e=>e.code==='PT409');
    const lightAfterSave=(await snapshot()).legacy;
    assert.deepEqual(lightAfterSave.feedback[fit],{complete:true});
    await db.query('select save_coaching_preference($1,$2)',['hrSource','"wrist"']);
    await db.query('select save_coaching_preference($1,$2)',['event',{name:'Road race',date:'2026-12-06',distanceM:8000}]);
    await db.query('select save_coaching_preference($1,$2)',['event',null]);
    assert.deepEqual((await snapshot()).legacy,lightAfterSave);
    const saved=(await db.query('select revision,state from fitness_libraries')).rows[0];
    assert.equal(saved.revision,7);
    assert.deepEqual(saved.state.activities,record.activities);
    assert.deepEqual(saved.state.originals,record.originals);
    assert.deepEqual(saved.state.feedback[fit],{...checkin,revision:1});
    assert.deepEqual(saved.state.coachingPreferences,{...record.coachingPreferences,event:null,hrSource:'wrist'});
    const index=async()=>(await db.query('select garmin_sync_snapshot() as snapshot')).rows[0].snapshot;
    const beforeBatch=await index();
    assert.equal(beforeBatch.revision,7);
    assert.equal(beforeBatch.state.activities[fit].provider.id,fit);
    assert.equal(beforeBatch.state.activities[fit].records,undefined);
    assert.equal(beforeBatch.state.activities[fit].provider.detail.unused,undefined);
    const batchSql='select commit_garmin_sync_batch($1,$2,$3,$4,$5,$6,$7) as revision';
    const args=[7,{new:run('new')},[],{},[],{other:{key:'stored-fit'}},
      {garminSync:{lastSuccessAt:'2026-11-30T00:00:00Z'},coachingPreferences:{hrSource:'invalid'}}];
    assert.equal((await db.query(batchSql,args)).rows[0].revision,8);
    await assert.rejects(db.query(batchSql,args),{code:'PT409'});
    const afterBatch=(await db.query('select state from fitness_libraries')).rows[0].state;
    assert.deepEqual(afterBatch.activities[fit],record.activities[fit]);
    assert.deepEqual(afterBatch.activities.new,run('new'));
    assert.deepEqual(afterBatch.feedback,saved.state.feedback);
    assert.deepEqual(afterBatch.coachingPreferences,saved.state.coachingPreferences);
    assert.equal((await snapshot()).legacy.activities.new.recordCount,2);
    const currentLight=(await snapshot()).legacy;
    assert.equal(currentLight.activities[fit].recordCount,2);
    assert.equal(currentLight.lastSync,'2026-11-30T00:00:00Z');
    await db.query(batchSql,[8,{},['new'],{},[],{},{}]);
    assert.deepEqual(Object.keys((await snapshot()).legacy.activities),[fit]);
    await switchOwner(other);
    await assert.rejects(db.query(saveSql,[fit,1,checkin]),e=>e.code==='PT404');
    assert.equal((await snapshot()).garminConfigured,false);
    assert.deepEqual(Object.keys((await snapshot()).legacy.activities),['second']);
    assert.deepEqual(Object.keys((await index()).state.activities),['second']);
    await db.exec('set role anon');
    await assert.rejects(db.query('select training_light_snapshot()'),{code:'42501'});
    await assert.rejects(db.query('select garmin_sync_snapshot()'),{code:'42501'});

    await db.exec(`reset role; create schema net;
      create table public.delivery(n serial,body jsonb);
      create function net.http_post(url text,body jsonb,timeout_milliseconds integer) returns int
        language sql as $$insert into public.delivery(body) values(body) returning n$$;
      create table public.training_worker_config(singleton boolean,origin text);
      insert into public.training_worker_config values(true,'https://test.example');
      grant select,insert on storage.objects to anon;`);
    await db.exec(await migration('20261205100000_garmin_sync_checkpoint.sql'));
    await db.exec(await migration('20261220170000_garmin_live_sync.sql'));
    const rpc=async(name,...args)=>(await db.query(`select ${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) as value`,args)).rows[0].value;
    const ticket=async()=>{
      await db.exec('reset role');
      return (await db.query('select body from delivery order by n desc limit 1')).rows[0].body;
    };
    const claim=async ({id,capability})=>{
      await db.exec('set role anon');
      return rpc('take_garmin_live_task',id,capability);
    };
    await switchOwner(owner);
    await assert.rejects(rpc('dispatch_garmin_live',owner),{code:'42501'});
    assert.equal((await rpc('garmin_live_status',true,false)).status,'checking');
    const listing=await ticket();
    assert.deepEqual(Object.keys(listing).sort(),['capability','id','version']);
    const scan=await claim(listing);
    assert.equal(scan.kind,'recent');
    assert.equal(await claim(listing),null);
    const signature='1'.repeat(64),sourceHash='2'.repeat(64),activityId='fit-'+sourceHash,providerId='1234';
    const item={id:providerId,signature,summary:{activityName:'New run',startTimeLocal:anchor+'T10:00:00',distance:5000,type:'running'}};
    assert.equal(await rpc('finish_garmin_live_task',listing.id,scan.lease,{status:'current',items:[item]}),true);
    const enrichment=await ticket();
    const importing=await claim(enrichment);
    assert.equal(importing.kind,'fit');
    assert.equal(importing.item.id,providerId);
    await db.exec('reset role');
    await switchOwner(other);
    assert.equal((await rpc('garmin_live_status',false,false)).status,'disconnected');
    await db.exec('reset role');
    await switchOwner(owner);
    assert.equal((await rpc('garmin_live_status',false,false)).pendingActivities[0].title,'New run');
    await db.exec('reset role; set role anon');
    const object=whose=>whose+'/originals/'+sourceHash+'.fit';
    const store=whose=>db.query("insert into storage.objects values('fitness-private',$1)",[object(whose)]);
    await assert.rejects(store(owner),{code:'42501'});
    await db.query("select set_config('request.headers',$1,false)",[JSON.stringify({'x-garmin-fit-lease':importing.lease})]);
    await assert.rejects(store(other),{code:'42501'});
    await store(owner);
    assert.equal((await db.query('select name from storage.objects')).rows[0].name,object(owner));
    const baseline=await rpc('read_garmin_live_library',enrichment.id,importing.lease);
    const newActivity={...run(activityId),sourceHash,provider:{id:providerId,detail:{listSignature:signature,activityTypeDTO:{typeKey:'running'}}}};
    assert.equal(await rpc('commit_garmin_live_library',enrichment.id,importing.lease,baseline.revision,
      {[activityId]:newActivity},[],{},[],{[sourceHash]:{key:object(owner)}},{}),true);
    assert.equal(await rpc('finish_garmin_live_task',enrichment.id,importing.lease,{status:'current',item}),true);
    await assert.rejects(rpc('read_garmin_live_library',enrichment.id,importing.lease),{code:'42501'});
    assert.equal((await db.query('select name from storage.objects')).rows.length,0);
    await db.exec('reset role');
    await switchOwner(owner);
    assert.equal((await db.query('select revision from fitness_libraries')).rows[0].revision,9);
    assert.equal((await snapshot()).legacy.activities[activityId].recordCount,2);
    assert.equal((await rpc('garmin_live_status',false,false)).pendingActivities.length,0);
    assert.equal(await rpc('save_garmin_live_feedback',activityId,0,checkin),1);
    assert.deepEqual((await snapshot()).legacy.feedback[activityId],{complete:true});
    await db.exec('reset role');
    await switchOwner(other);
    assert.equal((await snapshot()).legacy.activities[activityId],undefined);
    await assert.rejects(rpc('save_garmin_live_feedback',activityId,0,checkin),{code:'PT404'});
  }finally{await db.close();}
});

test('Training Today loads through a single projected read and keeps only the four recent rows',async()=>{
  const activities=Object.fromEntries(Array.from({length:6},(_,i)=>['run'+i,run('run'+i)]));
  const response={setHeader(){},end(value){this.body=JSON.parse(value);}};
  const api={config:{owner},user:{id:owner},json:async path=>{
    assert.equal(path,'/rest/v1/rpc/training_light_snapshot');
    return {legacy:{activities,feedback:{}},canonical:[],goals:[],manualDays:[],importedDays:[],garminConfigured:true};
  }};
  await privateHandler({url:'/api/training?window=90&view=today',method:'GET',headers:{}},response,'training',{
    env:{FITNESS_CLOUD_ENABLED:'1'},auth:async()=>api,configReader:()=>({memberAccounts:true}),
    libraryFactory:()=>({read(){throw Error('Full activity reads are forbidden on this route');}})
  });
  assert.equal(response.statusCode,200);
  assert.equal(response.body.sessions.length,4);
  assert.equal(response.body.summary.periods[0].recent.runs,6);
  assert.equal(response.body.latestSession.id,'run0');
  assert.doesNotMatch(JSON.stringify(response.body),/bestEfforts|routeMatches|latitude|records/);
});
