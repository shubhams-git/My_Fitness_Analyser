import { GarminClient, fitFromZip } from '../prototypes/garmin.mjs';
import { activityCoachingAnalytics, fetchGarminHeartProfile } from '../prototypes/garmin-coaching.mjs';
import { fetchGarminRecovery, mergeGarminRecovery } from '../prototypes/garmin-recovery.mjs';
import { supportedGarminKind } from '../prototypes/activity-kind.js';
import { applyGarmin, decodeActivity, mergeGarminActivity } from '../prototypes/library.mjs';

const pageSize=20, maxHistory=1000, maxFiles=4;
const historyFrom='2026-07-01';

function changed(item,activity){
  if(!activity)return true;
  const detail=activity.provider.detail,summary=detail?.summaryDTO;
  if(item.activityName!==undefined&&item.activityName!==detail?.activityName)return true;
  if(item.activityType.typeKey!==detail?.activityTypeDTO?.typeKey)return true;
  return ['distance','duration','elapsedDuration','movingDuration','averageHR','maxHR','elevationGain']
    .some(field=>Number.isFinite(item[field])&&Number.isFinite(summary?.[field])&&Math.abs(item[field]-summary[field])>0.02);
}

// Each step commits a small batch. A fresh scan can always resume from the newest page
// because Garmin IDs from earlier successful steps are already in the library.
export async function syncGarminStep(library,key,{offset=0,hadFailures=false,recoveryAnchor,
  client=new GarminClient(key),signal=AbortSignal.timeout(25000)}={}){
  const startedAt=new Date().toISOString();
  const result={startedAt,imported:0,updated:0,unchanged:0,skipped:0,failed:0,seen:0,complete:false,errors:[]};
  const snapshot=await library.garminSnapshot();
  const saved=new Map(Object.values(snapshot.state.activities).filter(a=>a.provider?.id).map(a=>[a.provider.id,a]));
  const pending=[],seen=new Set();
  const start=offset;
  let attempted=0,exhausted=false;
  const fail=(message,activityId)=>{
    result.failed++;
    result.errors.push({message,...(activityId?{activityId}:{})});
  };
  try{
    while(offset<maxHistory&&offset-start<pageSize*8&&attempted<maxFiles){
      if(signal.aborted)break;
      // The extra day covers differences between Garmin's search and local start dates.
      const page=await client.json(`/activitylist-service/activities/search/activities?start=${offset}&limit=${pageSize}&startDate=2026-06-30`,{signal});
      if(!Array.isArray(page)||page.length>pageSize)throw new Error('Garmin returned an unexpected activity list.');
      let consumed=0;
      for(const item of page){
        if(signal.aborted||attempted>=maxFiles||offset>=maxHistory)break;
        consumed++;
        offset++;
        const id=String(item?.activityId);
        if(!/^[1-9]\d{0,15}$/.test(id)||!Number.isSafeInteger(Number(id))){
          fail('Garmin returned an invalid activity identity.');
          continue;
        }
        if(seen.has(id))continue;
        seen.add(id);
        result.seen++;
        const day=item.startTimeLocal?.slice(0,10);
        if(!/^\d{4}-\d{2}-\d{2}$/.test(day||'')||day<historyFrom||!supportedGarminKind(item.activityType?.typeKey)){
          result.skipped++;
          continue;
        }
        if(!changed(item,saved.get(id))){
          result.unchanged++;
          continue;
        }
        attempted++;
        try{
          const [detail,archive]=await Promise.all([
            client.json('/activity-service/activity/'+id,{signal}),
            client.request('/download-service/files/activity/'+id,{binary:true,signal})
          ]);
          const bytes=fitFromZip(archive);
          const coachingAnalytics=activityCoachingAnalytics(detail.summaryDTO,item);
          pending.push({id,bytes,activity:applyGarmin(decodeActivity(bytes),id,{...detail,coachingAnalytics})});
        }catch(error){
          fail(error.status===404?'Garmin has listed this activity. Its original recording is still unavailable.':error.message,id);
        }
      }
      if(consumed===page.length&&page.length<pageSize){
        exhausted=true;
        break;
      }
    }
  }catch(error){
    fail(error.message);
    exhausted=true;
  }
  if(!exhausted&&offset>=maxHistory){
    exhausted=true;
    fail('The 1,000-activity history limit was reached.');
  }
  if(!exhausted&&offset===start){
    exhausted=true;
    fail('Garmin took too long to respond. Try syncing again.');
  }
  result.finishedAt=new Date().toISOString();
  if(pending.length||exhausted){
    const savedResult=await library.mutateGarmin(data=>{
      const committed={...result,errors:[...result.errors]};
      for(const item of pending){
        try{
          const {id,outcome}=mergeGarminActivity(data,item.activity,item.bytes);
          committed[outcome]++;
          if(outcome==='imported'||outcome==='updated')committed.activityId??=id;
        }catch(error){
          committed.failed++;
          committed.errors.push({activityId:item.id,message:error.message});
        }
      }
      committed.complete=exhausted&&!hadFailures&&!committed.failed;
      if(exhausted){
        data.garminSync={...committed,lastSuccessAt:committed.complete?committed.finishedAt:data.garminSync?.lastSuccessAt??null};
      }
      return committed;
    },snapshot);
    Object.assign(result,savedResult);
  }
  if(!exhausted)result.nextOffset=offset;
  // Recovery is independent of recording ingestion. Keep the previous observations
  // if Garmin or storage is unavailable, and save recordings before requesting it.
  if(exhausted&&recoveryAnchor&&(result.complete||result.seen>0)){
    try{
      const [feeds,heartProfile]=await Promise.all([fetchGarminRecovery(client,recoveryAnchor),fetchGarminHeartProfile(client)]);
      await library.mutateGarmin(data=>{
        data.garminRecovery=mergeGarminRecovery(data.garminRecovery,feeds);
        if(heartProfile)data.garminHeartProfile={...heartProfile,observedOn:recoveryAnchor};
      });
      result.recovery=Object.fromEntries(Object.entries(feeds).map(([domain,feed])=>[domain,feed.state]));
    }catch{
      result.recovery={storage:'unavailable'};
    }
  }
  return result;
}
