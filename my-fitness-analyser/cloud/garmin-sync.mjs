import { createHash } from 'node:crypto';
import { GarminClient, fitFromZip } from '../prototypes/garmin.mjs';
import { activityCoachingAnalytics, fetchGarminHeartProfile } from '../prototypes/garmin-coaching.mjs';
import { fetchGarminRecovery, mergeGarminRecovery } from '../prototypes/garmin-recovery.mjs';
import { supportedGarminKind } from '../prototypes/activity-kind.js';
import { applyGarmin, decodeActivity, mergeGarminActivity } from '../prototypes/library.mjs';

const pageSize=20, maxHistory=1000, maxFiles=4;
const historyFrom='2026-07-01';
const summaryFields=['distance','duration','elapsedDuration','movingDuration','averageHR','maxHR','elevationGain',
  'startTimeLocal','startTimeGMT'];
const listFields=[...summaryFields,'activityName','calories','trainingEffect','anaerobicTrainingEffect',
  ...Array.from({length:5},(_,i)=>'hrTimeInZone_'+(i+1))];
const normalizedTime=value=>typeof value==='string'?value.replace(' ','T').slice(0,19):null;
export const garminListSignature=item=>createHash('sha256').update(JSON.stringify([item.activityType.typeKey,
  ...listFields.map(field=>field.startsWith('startTime')?normalizedTime(item[field]):item[field]??null)])).digest('hex');

export function garminFailure(error,fallback='provider'){
  if(error?.status===429||error?.retryAfter>3)return {status:'rate-limited',retryAfter:error.retryAfter};
  if([401,403].includes(error?.status))return {status:'reconnect'};
  return {status:fallback};
}

function changed(item,activity,signature){
  if(!activity)return true;
  const detail=activity.provider.detail,summary=detail?.summaryDTO;
  if(detail?.listSignature)return detail.listSignature!==signature;
  if(item.activityName!==undefined&&item.activityName!==detail?.activityName)return true;
  if(item.activityType.typeKey!==detail?.activityTypeDTO?.typeKey)return true;
  return summaryFields.some(field=>{
    if(field.startsWith('startTime'))return summary?.[field]&&normalizedTime(item[field])&&
      normalizedTime(item[field])!==normalizedTime(summary[field]);
    return Number.isFinite(item[field])&&(!Number.isFinite(summary?.[field])||Math.abs(item[field]-summary[field])>0.02);
  });
}

// Each step commits a small batch. A fresh scan can always resume from the newest page
// because Garmin IDs from earlier successful steps are already in the library.
export async function syncGarminStep(library,key,{offset=0,previousId,hadFailures=false,background=false,recentOnly=false,
  client=new GarminClient(key),signal=AbortSignal.timeout(35000)}={}){
  const startedAt=new Date().toISOString();
  const result={startedAt,imported:0,updated:0,unchanged:0,skipped:0,failed:0,seen:0,complete:false,errors:[]};
  const snapshot=await library.garminSnapshot();
  const saved=new Map(Object.values(snapshot.state.activities).filter(a=>a.provider?.id).map(a=>[a.provider.id,a]));
  const pending=[],seen=new Set();
  let start=offset,attempted=0,exhausted=false,lastId=previousId;
  // On a fresh scan prioritise the first new recording over backfill.
  // Incremental scans stop after one page unless all entries are new.
  const fileLimit=background&&offset===0?1:maxFiles;
  const fail=(message,activityId)=>{
    result.failed++;
    result.errors.push({message,...(activityId?{activityId}:{})});
  };
  try{
    while(offset<maxHistory&&offset-start<pageSize*8&&attempted<fileLimit){
      if(signal.aborted)break;
      // The extra day covers differences between Garmin's search and local start dates.
      const verify=offset===start&&offset>0&&previousId!=null;
      const page=await client.json(`/activitylist-service/activities/search/activities?start=${offset-Number(verify)}&limit=${pageSize}&startDate=2026-06-30`,{signal});
      if(!Array.isArray(page)||page.length>pageSize)throw new Error('Garmin returned an unexpected activity list.');
      // Inserts or removals during a paused scan can shift Garmin's positional pages.
      if(verify&&String(page[0]?.activityId)!==previousId){
        offset=start=0;
        continue;
      }
      let consumed=Number(verify);
      for(const item of page.slice(consumed)){
        if(signal.aborted||attempted>=fileLimit||offset>=maxHistory)break;
        consumed++;
        offset++;
        const id=String(item?.activityId);
        const priorId=lastId;
        lastId=id;
        if(!/^[1-9]\d{0,15}$/.test(id)||!Number.isSafeInteger(Number(id))){
          fail('Garmin returned an invalid activity identity.');
          continue;
        }
        if(seen.has(id))continue;
        seen.add(id);
        result.seen++;
        const day=typeof item.startTimeLocal==='string'?item.startTimeLocal.slice(0,10):null;
        if(!/^\d{4}-\d{2}-\d{2}$/.test(day||'')||day<historyFrom||!supportedGarminKind(item.activityType?.typeKey)){
          result.skipped++;
          continue;
        }
        const signature=garminListSignature(item);
        if(!changed(item,saved.get(id),signature)){
          result.unchanged++;
          continue;
        }
        attempted++;
        try{
          const recordingSignal=AbortSignal.any([signal,AbortSignal.timeout(18000)]);
          const [detail,archive]=await Promise.all([
            client.json('/activity-service/activity/'+id,{signal:recordingSignal}),
            client.request('/download-service/files/activity/'+id,{binary:true,signal:recordingSignal})
          ]);
          const bytes=fitFromZip(archive);
          const coachingAnalytics=activityCoachingAnalytics(detail.summaryDTO,item);
          pending.push({id,bytes,activity:applyGarmin(decodeActivity(bytes),id,{...detail,coachingAnalytics,listSignature:signature})});
        }catch(error){
          if(signal.aborted){
            offset--;
            consumed--;
            lastId=priorId;
            break;
          }
          const failure=garminFailure(error,error.status===404?'original-pending':'incomplete');
          fail(error.status===404?'Garmin has listed this activity. Its original recording is still unavailable.':error.message,id);
          result.failure??=failure;
          if(['rate-limited','reconnect'].includes(failure.status)){
            result.failure=failure;
            exhausted=true;
            break;
          }
        }
      }
      if(exhausted)break;
      if(consumed===page.length&&(page.length<pageSize||recentOnly&&result.unchanged>0)){
        exhausted=true;
        break;
      }
    }
  }catch(error){
    fail(error.message);
    result.failure=garminFailure(error);
    exhausted=true;
  }
  if(!exhausted&&offset>=maxHistory){
    exhausted=true;
    fail('The 1,000-activity history limit was reached.');
    result.failure={status:'history-limit'};
  }
  if(!exhausted&&offset===start){
    exhausted=true;
    fail('Garmin took too long to respond. Try syncing again.');
    result.failure={status:'provider'};
  }
  result.finishedAt=new Date().toISOString();
  if(background&&!pending.length&&exhausted&&!hadFailures&&!result.failed){
    // No FIT or metadata changes. Store the time in the lightweight
    // checkpoint rather than rewriting the complete JSONB activity library.
    result.complete=true;
  }else if(pending.length||exhausted){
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
  if(!exhausted){
    result.nextOffset=offset;
    result.previousId=lastId;
  }
  return result;
}

export async function syncGarminRecovery(library,client,anchor){
  let failure;
  const onError=error=>{
    const candidate=garminFailure(error,'recovery');
    if(candidate.status==='rate-limited'&&
      (failure?.status!=='rate-limited'||candidate.retryAfter>failure.retryAfter))failure=candidate;
    else if(candidate.status==='reconnect'&&failure?.status!=='rate-limited')failure=candidate;
  };
  const [feeds,heartProfile]=await Promise.all([
    fetchGarminRecovery(client,anchor,{onError}),fetchGarminHeartProfile(client,{onError})
  ]);
  const available=Object.values(feeds).filter(feed=>feed.state==='fetched').length;
  if(available||heartProfile)await library.mutateGarmin(data=>{
    data.garminRecovery=mergeGarminRecovery(data.garminRecovery,feeds);
    if(heartProfile)data.garminHeartProfile={...heartProfile,observedOn:anchor};
  });
  return failure??(available===Object.keys(feeds).length?null:{status:'recovery'});
}
