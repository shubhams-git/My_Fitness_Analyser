import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {queueGarmin} from '../cloud/garmin-queue.mjs';
import {runGarminDispatch} from '../api/garmin-worker.mjs';
import {syncGarminStep} from '../cloud/garmin-sync.mjs';

const id='20000000-0000-4000-8000-000000000001',other='20000000-0000-4000-8000-000000000002';
const migration=name=>readFile(new URL('../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');

test('the database dispatch survives reloads, handles crashed workers, unguessable claims, rate limits, retries and expiry',async()=>{
  const db=new PGlite();
  try{
    await db.exec(`create role anon; create role authenticated;
      create schema auth; create schema net; create schema cron;
      create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      create table fitness_owners(owner_id uuid primary key);
      create table fitness_garmin_credentials(owner_id uuid primary key);
      create table fitness_sync_leases(owner_id uuid primary key,garmin_job jsonb,garmin_next_check timestamptz);
      insert into fitness_owners values('${id}'),('${other}');
      insert into fitness_garmin_credentials values('${id}');
      create table training_worker_config(singleton boolean,origin text);
      insert into training_worker_config values(true,'https://example.test');
      create table delivery(n serial,host text,payload jsonb);
      create function net.http_post(url text,body jsonb,timeout_milliseconds integer)
        returns integer language sql as $$insert into public.delivery(host,payload) values(url,body) returning n$$;
      create function cron.schedule(text,text,text) returns int language sql as $$select 1$$;`);
    await db.exec(await migration('20261216010000_garmin_queue'));
    const rpc=async(name,...args)=>(await db.query(`select public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) as result`,args)).rows[0].result;
    const use=async owner=>db.exec(`set role authenticated; set request.jwt.claim.sub='${owner}'`);
    const schedule=(force=false,watch=false)=>rpc('request_garmin_dispatch','x'.repeat(80),new Date(Date.now()+600000).toISOString(),force,watch);
    const deliveries=async()=>{
      await db.exec('reset role');
      return (await db.query('select * from delivery order by n')).rows;
    };
    const claim=async payload=>{
      await db.exec('set role anon');
      return rpc('take_garmin_dispatch',payload.id,payload.capability);
    };
    await use(other);
    assert.equal((await schedule()).disconnected,true);
    await use(id);
    assert.equal((await schedule()).queued,true);
    assert.equal((await schedule(true)).queued,true);
    assert.equal((await schedule(false,true)).pending,true);
    await assert.rejects(db.query('select * from garmin_dispatches'),{code:'42501'});
    await assert.rejects(rpc('dispatch_garmin_jobs'),{code:'42501'});
    const sent=await deliveries();
    assert.equal(sent.length,1);
    const first=sent[0].payload;
    assert.deepEqual(Object.keys(first).sort(),['capability','id']);
    assert.equal(sent[0].host,'https://example.test/api/garmin-worker');
    assert.equal(await claim({...first,capability:other}),null);
    const job=await claim(first);
    assert.equal(job.owner,id);
    assert.equal(await claim(first),null);
    await db.exec("reset role; update garmin_dispatches set lease_until=now()-interval '1 minute',dispatched_at=now()-interval '6 minutes'");
    assert.equal(await rpc('dispatch_garmin_jobs'),1);
    const second=(await deliveries()).at(-1).payload;
    assert.equal(await claim(first),null);
    const next=await claim(second);
    assert.equal(await rpc('end_garmin_dispatch',first.id,job.lease,null),false);
    assert.equal(await rpc('end_garmin_dispatch',first.id,next.lease,0),true);
    const continuation=await claim((await deliveries()).at(-1).payload);
    assert.equal(await rpc('end_garmin_dispatch',first.id,continuation.lease,60),true);
    await db.exec(`reset role; insert into fitness_sync_leases values('${id}','{"status":"rate-limited"}',now()+interval '1 minute')`);
    await use(id);
    assert.equal((await schedule(true)).job.status,'rate-limited');
    assert.equal((await deliveries()).length,3);
    await db.exec("update garmin_dispatches set available_at=now()-interval '1 minute'");
    assert.equal(await rpc('dispatch_garmin_jobs'),1);
    await db.exec("update garmin_dispatches set valid_until=now()-interval '1 minute'");
    assert.equal(await rpc('dispatch_garmin_jobs'),0);
    assert.equal((await db.query('select * from garmin_dispatches')).rows.length,0);
  }finally{await db.close();}
});

test('server task keeps credentials opaque, seals by member and schedules immediate continuation after first import',async()=>{
  const env={SUPABASE_URL:'https://test.supabase.co',SUPABASE_ANON_KEY:'public',APP_ORIGIN:'https://app.test',GARMIN_CREDENTIAL_ENCRYPTION_KEY:'cd'.repeat(32)};
  const token='a.'+Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+1800})).toString('base64url')+'.b';
  let sealed,delay,owner=id;
  const result=await queueGarmin({token,config:{owner,url:env.SUPABASE_URL},json:async(path,{body})=>{
    sealed=body.sealed;
    assert.ok(!sealed.includes(token));
    return {job:{},pending:true,busy:true,queued:true};
  }},{secret:env.GARMIN_CREDENTIAL_ENCRYPTION_KEY});
  assert.equal(result.phase,'queued');
  assert.ok(!JSON.stringify(result).includes(sealed));
  const makeApi=(config,token)=>({config,token,json:async(path,{body})=>{
    if(path.endsWith('take_garmin_dispatch'))return {owner,envelope:sealed,lease:other};
    delay=body.delay_seconds;
    return true;
  }});
  const check=async(api,lib,credentials,options)=>{
    assert.equal(api.token,token);
    assert.equal(api.config.owner,id);
    assert.equal(credentials.owner,id);
    assert.equal(options.background,true);
    return {more:true,retryIn:0};
  };
  await runGarminDispatch({id,capability:other},{env,makeApi,check});
  assert.equal(delay,0);
  owner=other;
  await assert.rejects(runGarminDispatch({id,capability:other},{env,makeApi,check}),{status:503});
  assert.equal(delay,60);
});

test('an unchanged recent page requires one provider request and no heavy library rewrite',async()=>{
  const activities={},page=[];
  for(let n=1;n<=20;n++){
    page.push({activityId:n,startTimeLocal:'2026-10-15T10:30:00',activityType:{typeKey:'running'}});
    activities[n]={provider:{id:String(n),detail:{activityTypeDTO:{typeKey:'running'}}}};
  }
  let calls=0;
  const library={garminSnapshot:async()=>({state:{activities}}),mutateGarmin:async()=>assert.fail('unchanged')};
  const result=await syncGarminStep(library,null,{client:{json:async()=>{calls++;return page;}},background:true,recentOnly:true});
  assert.equal(calls,1);
  assert.equal(result.complete,true);
  assert.equal(result.unchanged,20);
});

test('returning from Workouts only observes an existing job and updates Training after the saved Garmin checkpoint',async t=>{
  const paths=[],events=[];
  t.mock.timers.enable({apis:['setTimeout']});
  const globals={location:{origin:'https://fitness.invalid'},document:{hidden:false},navigator:{onLine:true},
    addEventListener(){},dispatchEvent:event=>events.push(event.type)};
  for(const [name,value] of Object.entries(globals)){
    const original=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{value,configurable:true});
    t.after(()=>original?Object.defineProperty(globalThis,name,original):delete globalThis[name]);
  }
  t.mock.method(globalThis,'fetch',async(path,options)=>{
    if(!path.startsWith('/api/garmin'))return Response.json({viewer:{id}});
    paths.push({path,keepalive:options.keepalive,method:options.method});
    return Response.json(paths.length===1?{status:'checking',pending:true,retryIn:3}:
      {status:'current',changedAt:'committed',pending:false,retryIn:90});
  });
  const {refreshView,viewSnapshot,startGarminCheck,resumeGarmin,privateJson}=await import('../prototypes/session.js?check-queue');
  const training='/api/training?view=today',workouts='/api/private?route=workouts';
  await refreshView(training,'training');
  await refreshView(workouts,'workouts');
  await startGarminCheck();
  assert.ok(viewSnapshot(training,'training'));
  document.hidden=true;
  t.mock.timers.tick(3000);
  assert.equal(paths.length,1);
  document.hidden=false;
  resumeGarmin();
  await startGarminCheck();
  assert.deepEqual(paths,[
    {path:'/api/garmin/sync?force=0',keepalive:true,method:'POST'},
    {path:'/api/garmin/sync?force=0&observe=1',keepalive:true,method:'POST'}
  ]);
  assert.deepEqual(events,['mfa-garmin-saved']);
  assert.equal(viewSnapshot(training,'training'),undefined);
  assert.ok(viewSnapshot(workouts,'workouts'));
  await refreshView(training,'training');
  await privateJson(workouts,{method:'POST'});
  assert.equal(viewSnapshot(workouts,'workouts'),undefined);
  assert.equal(viewSnapshot(training,'training'),undefined);
});
