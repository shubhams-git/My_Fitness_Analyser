import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { Encoder,Profile } from '@garmin/fitsdk';
import { LocalLibrary,applyGarmin,decodeActivity } from '../prototypes/library.mjs';
import {fitCoachingAnalytics} from '../prototypes/garmin-coaching.mjs';
import { fitFromZip,GarminClient,GarminSync } from '../prototypes/garmin.mjs';
import {syncGarminStep} from '../cloud/garmin-sync.mjs';
import {CloudLibrary,emptyLibrary} from '../cloud/supabase.mjs';

function fit(distance=100){const e=new Encoder(),start=new Date('2026-01-01T00:00:00Z');e.onMesg(Profile.MesgNum.FILE_ID,{type:'activity',manufacturer:'development',product:1,timeCreated:start});e.onMesg(Profile.MesgNum.RECORD,{timestamp:start,distance:0});e.onMesg(Profile.MesgNum.RECORD,{timestamp:new Date(+start+60000),distance});e.onMesg(Profile.MesgNum.SESSION,{startTime:start,timestamp:new Date(+start+60000),sport:'running',totalDistance:distance,totalTimerTime:60,totalElapsedTime:60});return Buffer.from(e.close());}
function zip(bytes,name='activity.fit'){const data=deflateRawSync(bytes),n=Buffer.from(name),local=Buffer.alloc(30),central=Buffer.alloc(46),end=Buffer.alloc(22);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(8,8);local.writeUInt32LE(data.length,18);local.writeUInt32LE(bytes.length,22);local.writeUInt16LE(n.length,26);central.writeUInt32LE(0x02014b50);central.writeUInt16LE(8,10);central.writeUInt32LE(data.length,20);central.writeUInt32LE(bytes.length,24);central.writeUInt16LE(n.length,28);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,10);end.writeUInt32LE(central.length+n.length,12);end.writeUInt32LE(local.length+n.length+data.length,16);return Buffer.concat([local,n,data,central,n,end]);}
const makeLibrary=async()=>new LocalLibrary(pathToFileURL((await mkdtemp(join(tmpdir(),'fitness-garmin-')))+ '/'));
test('cloud history cutoff skips old and undated Garmin entries before requesting details or originals',async()=>{
  const library=await makeLibrary(),requests=[];
  const sync=new GarminSync(library,{cutoff:'2026-07-01',keyReader:async()=>'test',clientFactory:()=>({json:async path=>{requests.push(path);return [{activityId:123,startTimeLocal:'2026-01-01T11:00:00',activityType:{typeKey:'running'}},{activityId:124,activityType:{typeKey:'running'}}];},request:async()=>{throw new Error('Must not download');}})});
  const result=await sync.run();assert.equal(result.skipped,2);assert.equal(result.complete,true);assert.equal(requests.length,1);assert.equal(Object.keys((await library.read()).activities).length,0);
});
const detail={activityId:123,activityName:'Synthetic Garmin run',summaryDTO:{startTimeGMT:'2026-01-01T00:00:00',startTimeLocal:'2026-01-01T11:00:00',movingDuration:50},activityTypeDTO:{typeKey:'running'}};

test('ZIP extraction reads one FIT in memory and rejects corrupt/non-FIT archives',()=>{const bytes=fit();assert.deepEqual(fitFromZip(zip(bytes,'../../private.fit')),bytes);assert.throws(()=>fitFromZip(zip(bytes,'notes.txt')));assert.throws(()=>fitFromZip(Buffer.from('broken')));assert.throws(()=>fitFromZip(zip(bytes).subarray(0,30)));const tiny=applyGarmin(decodeActivity(fit(.78)),'123',detail);assert.ok(tiny.distance>0&&tiny.distance<10);assert.match(tiny.observation.title,/no usable distance/);assert.equal(tiny.records[0].lat,null);assert.throws(()=>applyGarmin(decodeActivity(bytes),'456',detail),/did not match/);});
test('Garmin client refreshes an expired token once and retries throttling without exposing bodies',async()=>{let calls=0,auth=0;const client=new GarminClient('secret',{pause:async()=>{},fetcher:async(url,options)=>{calls++;if(url.includes('token')){auth++;return new Response('test.token.jwt');}if(auth===1)return new Response('sensitive provider response',{status:401});if(calls===4)return new Response('slow',{status:429});assert.equal(options.headers.Authorization,'Bearer test.token.jwt');return new Response('{}');}});assert.deepEqual(await client.json('/activity'),{});assert.equal(auth,2);assert.equal(calls,5);const denied=new GarminClient('secret',{fetcher:async()=>new Response('private key secret',{status:403})});await assert.rejects(denied.json('/activity'),e=>!e.message.includes('secret')&&!e.message.includes('private key'));});
test('Garmin identity updates preserve check-ins, originals and metadata through backup restore',async()=>{const library=await makeLibrary(),bytes=fit();await library.import(bytes);assert.equal(await library.importGarmin(bytes,'123',detail),'updated');let saved=await library.read();const id=Object.keys(saved.activities)[0];await library.save(id,{answers:{effort:'4',breathing:'sentences',discomfort:'none',finish:'right'}},[id]);assert.equal(await library.importGarmin(bytes,'123',detail),'unchanged');assert.equal(await library.importGarmin(fit(110),'123',{...detail,activityName:'Renamed run'}),'updated');saved=await library.read();assert.equal(Object.keys(saved.activities).length,1);assert.equal(saved.feedback[id].answers.effort,'4');assert.equal(Object.keys(saved.originals).length,2);const restored=await makeLibrary();await restored.restore(saved);const copy=await restored.read();assert.equal(copy.activities[id].provider.id,'123');assert.equal(copy.activities[id].title,'Renamed run');assert.equal(copy.activities[id].moving,50);assert.equal(copy.activities[id].date,'2026-01-01');assert.equal(copy.feedback[id].answers.effort,'4');});
test('paginated sync is resumable after a failed file and reports unsupported activities',async()=>{const library=await makeLibrary();let failing=true;const sync=new GarminSync(library,{keyReader:async()=> 'test',clientFactory:()=>({json:async path=>path.includes('search')?(path.includes('start=0&')?Array.from({length:20},(_,i)=>({activityId:i+123,activityType:{typeKey:i?'breathwork':'running'}})) : []):detail,request:async()=>{if(failing)throw new Error('Temporary failure');return zip(fit());}})});let result=await sync.run();assert.equal(result.complete,false);assert.equal(result.failed,1);assert.equal(result.skipped,19);assert.equal((await sync.status()).lastSuccessAt,null);failing=false;result=await sync.run();assert.equal(result.complete,true);assert.equal(result.imported,1);assert.equal((await sync.status()).running,false);assert.ok((await sync.status()).lastSuccessAt);result=await sync.run();assert.equal(result.unchanged,1);assert.equal(Object.keys((await library.read()).activities).length,1);});

test('Garmin sync preserves list zone times, detail effort, and documented running zone settings',async()=>{
  const library=await makeLibrary();
  const running={sport:'RUNNING',trainingMethod:'HR_MAX',zone1Floor:0,zone2Floor:120,zone3Floor:140,zone4Floor:160,zone5Floor:180,
    maxHeartRateUsed:194,lactateThresholdHeartRateUsed:173,displayName:'never persist'};
  const session={...detail,summaryDTO:{...detail.summaryDTO,trainingEffect:3.1,anaerobicTrainingEffect:.4,activityTrainingLoad:78,trainingEffectLabel:'AEROBIC_BASE',avgGradeAdjustedSpeed:2.5,groundContactTime:280,verticalRatio:8,averagePower:250}};
  const zones=Object.fromEntries([100,200,300,400,500].map((value,i)=>['hrTimeInZone_'+(i+1),value]));
  const sync=new GarminSync(library,{recoveryAnchor:'2026-11-28',keyReader:async()=> 'test',clientFactory:()=>({
    json: async path => path.includes('search')?[{activityId:123,activityType:{typeKey:'running'},...zones}]:
      path.includes('heartRateZones')?[{...running,sport:'DEFAULT',maxHeartRateUsed:181},running]:
      path.includes('activity-service')?session:[],
    request:async()=>zip(fit())
  })});
  assert.equal((await sync.run()).complete,true);
  const data=await library.read();
  assert.deepEqual(data.garminHeartProfile,{zoneBasis:'%MaxHR',zoneSport:'running',hrZoneFloorsBpm:[0,120,140,160,180],
    maxHrBpm:194,lactateThresholdHrBpm:173,observedOn:'2026-11-28'});
  assert.deepEqual(Object.values(data.activities)[0].provider.detail.coachingAnalytics,{
    primaryBenefit:'base',gapSPerKm:400,groundContactMs:280,verticalRatioPct:8,runningPowerW:250,
    aerobicTrainingEffect:3.1,anaerobicTrainingEffect:.4,activityTrainingLoad:78,hrZoneSeconds:[100,200,300,400,500]
  });
  assert.equal((await sync.run()).unchanged,1);
  assert.deepEqual(fitCoachingAnalytics({workoutRpe:20,workoutFeel:75}),{garminRpe:2,garminFeel:75});
  assert.deepEqual(fitCoachingAnalytics({}),{});
});

test('hosted Garmin sync saves a long run and skips its FIT on retry after a partial batch',async()=>{
  const start=new Date('2026-11-29T00:00:00Z');
  const longRun=new Encoder();
  longRun.onMesg(Profile.MesgNum.FILE_ID,{type:'activity',manufacturer:'development',product:1,timeCreated:start});
  for(let t=0;t<5800;t++){
    longRun.onMesg(Profile.MesgNum.RECORD,{timestamp:new Date(+start+t*1000),distance:t*2.5,heartRate:140});
  }
  longRun.onMesg(Profile.MesgNum.SESSION,{startTime:start,timestamp:new Date(+start+5800000),sport:'running',
    totalDistance:14500,totalTimerTime:5800,totalElapsedTime:5800,avgHeartRate:140});
  const longBytes=Buffer.from(longRun.close()),longId='126';
  const activities=Array.from({length:6},(_,i)=>({activityId:126-i,activityName:'Run '+i,
    startTimeLocal:'2026-11-29T11:00:00',activityType:{typeKey:'running'}}));
  let state=emptyLibrary(),revision=0,commits=0,snapshots=0,fail=true;
  const uploads=new Map(),downloads=[];
  const library=new CloudLibrary({
    config:{owner:'synthetic-owner'},
    json:async path=>{
      assert.equal(path,'/rest/v1/rpc/garmin_sync_snapshot');
      snapshots++;
      const index=structuredClone(state);
      for(const activity of Object.values(index.activities))delete activity.records;
      return {revision,state:index};
    },
    request:async(path,{body,method}={})=>{
      if(path.includes('/storage/')){
        assert.equal(method,'POST');
        assert.ok(!uploads.has(path));
        uploads.set(path,Buffer.from(body));
        return new Response(null,{status:201});
      }
      assert.equal(body.expected_revision,revision);
      assert.equal(path,'/rest/v1/rpc/commit_garmin_sync_batch');
      assert.deepEqual(body.removed_activities,[]);
      assert.deepEqual(body.removed_feedback,[]);
      Object.assign(state.activities,body.changed_activities);
      Object.assign(state.feedback,body.changed_feedback);
      Object.assign(state.originals,body.new_originals);
      Object.assign(state,body.sync_metadata);
      commits++;revision++;
      return Response.json(revision);
    }
  });
  const client={
    json:async path=>{
      if(path.includes('search/activities')){
        const params=new URL(path,'https://garmin.invalid').searchParams;
        assert.equal(params.get('startDate'),'2026-06-30');
        return activities.slice(Number(params.get('start')));
      }
      const id=path.split('/').at(-1);
      const item=activities.find(row=>String(row.activityId)===id);
      return {...detail,activityId:item.activityId,activityName:item.activityName,summaryDTO:id===longId?{
        startTimeGMT:'2026-11-29T00:00:00',startTimeLocal:item.startTimeLocal,
        elapsedDuration:5800,duration:5800,distance:14500,averageHR:140
      }:{}};
    },
    request:async path=>{
      const id=path.split('/').at(-1);
      downloads.push(id);
      if(id==='125'&&fail)throw Object.assign(new Error('Missing original'),{status:404});
      return zip(id===longId?longBytes:fit(Number(id)));
    }
  };
  const first=await syncGarminStep(library,'test',{client});
  assert.equal(first.nextOffset,4);
  assert.equal(first.imported,3);
  assert.equal(first.failed,1);
  assert.match(first.errors[0].message,/original recording is still unavailable/);
  assert.equal(state.activities[first.activityId].records.length,5800);
  assert.equal(state.activities[first.activityId].elapsed,5800);
  assert.equal(state.activities[first.activityId].fitSummary.hr,140);
  assert.equal(commits,1);
  assert.equal(snapshots,1);
  assert.ok([...uploads.values()].some(bytes=>bytes.equals(longBytes)));

  const continued=await syncGarminStep(library,'test',{client,offset:first.nextOffset,hadFailures:true});
  assert.equal(continued.imported,2);
  assert.equal(continued.complete,false);
  assert.equal(state.garminSync.lastSuccessAt,null);

  fail=false;
  const retry=await syncGarminStep(library,'test',{client});
  assert.equal(retry.complete,true);
  assert.equal(retry.imported,1);
  assert.equal(retry.unchanged,5);
  assert.equal(downloads.filter(id=>id===longId).length,1);
  assert.equal(Object.keys(state.activities).length,6);
  assert.equal(uploads.size,6);
  assert.ok(state.garminSync.lastSuccessAt);
});
