import { CloudError, CloudLibrary } from './supabase.mjs';
import { GarminKeyError, openGarminKey, sealGarminKey } from './garmin-credentials.mjs';
import { GarminClient, fitFromZip } from '../prototypes/garmin.mjs';
import { activityCoachingAnalytics } from '../prototypes/garmin-coaching.mjs';
import { supportedGarminKind } from '../prototypes/activity-kind.js';
import { applyGarmin, decodeActivity, mergeGarminActivity } from '../prototypes/library.mjs';
import { garminFailure, garminListSignature, syncGarminRecovery } from './garmin-sync.mjs';
import { localDay } from './journal.mjs';

const pageSize=20, historyLimit=1000;
const listPath='/activitylist-service/activities/search/activities';
const listMetrics=['distance','duration',...Array.from({length:5},(_,i)=>'hrTimeInZone_'+(i+1))];
const timeout=(ms)=>AbortSignal.timeout(ms);

export async function garminLiveStatus(api,credentials,{nudge=false,manual=false}={}){
  if(!credentials)throw new CloudError(409,'Connect Garmin in Account before syncing your account.');
  return api.json('/rest/v1/rpc/garmin_live_status',{method:'POST',body:{nudge,manual}});
}

async function scan(client,kind,cursor){
  const offset=kind==='history'?(cursor?.offset??0):0;
  const verify=offset>0&&cursor?.previousId!=null;
  const page=await client.json(`${listPath}?start=${offset-Number(verify)}&limit=${pageSize}&startDate=2026-06-30`,{signal:timeout(12000)});
  if(!Array.isArray(page)||page.length>pageSize)throw new Error('Garmin returned an unexpected activity list.');
  if(verify&&String(page[0]?.activityId)!==cursor.previousId)return {items:[],cursor:{offset:0}};
  const items=new Map();
  for(const item of page.slice(Number(verify))){
    const id=String(item?.activityId),start=item?.startTimeLocal,type=item?.activityType?.typeKey;
    if(!/^[1-9]\d{0,15}$/.test(id)||!Number.isSafeInteger(Number(id))||
      typeof start!=='string'||!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(start)||start.slice(0,10)<'2026-07-01'||!supportedGarminKind(type))continue;
    const summary={type,startTimeLocal:start.replace(' ','T').slice(0,19),
      activityName:typeof item.activityName==='string'?item.activityName.slice(0,160):'Garmin activity'};
    for(const key of listMetrics)if(Number.isFinite(item[key]))summary[key]=item[key];
    items.set(id,{id,signature:garminListSignature(item),summary});
  }
  const next=offset+page.length-Number(verify);
  return {items:[...items.values()],...(kind==='history'&&page.length===pageSize&&next<historyLimit
    ?{cursor:{offset:next,previousId:String(page.at(-1)?.activityId)}}:{})};
}

function leasedLibrary(broker,job,task){
  const snapshot='/rest/v1/rpc/garmin_sync_snapshot';
  const commit='/rest/v1/rpc/commit_garmin_sync_batch';
  const fitPrefix='/storage/v1/object/fitness-private/'+job.owner+'/originals/';
  const api={config:{...broker.config,owner:job.owner},
    json(path,options){
      if(path!==snapshot)throw new Error('Unexpected Garmin library read.');
      return broker.json('/rest/v1/rpc/read_garmin_live_library',{...options,body:task});
    },
    request(path,options){
      if(path===commit)return broker.request('/rest/v1/rpc/commit_garmin_live_library',{...options,body:{...options.body,...task}});
      if(path.startsWith(fitPrefix)){
        const read=options.method!=='POST';
        const headers={...options.headers,'x-garmin-fit-lease':job.lease};
        if(broker.config.key.startsWith('eyJ'))headers.Authorization='Bearer '+broker.config.key;
        return broker.request(read?path.replace('/object/','/object/authenticated/'):path,{...options,headers});
      }
      throw new Error('Unexpected Garmin library write.');
    }
  };
  return new CloudLibrary(api);
}

async function importRecording(library,client,item){
  const id=item.id;
  const signal=timeout(18000);
  const [detail,archive]=await Promise.all([
    client.json('/activity-service/activity/'+id,{signal}),
    client.request('/download-service/files/activity/'+id,{binary:true,signal})
  ]);
  const bytes=fitFromZip(archive);
  const coachingAnalytics=activityCoachingAnalytics(detail.summaryDTO,item.summary);
  const activity=applyGarmin(decodeActivity(bytes),id,{...detail,coachingAnalytics,listSignature:item.signature});
  await library.mutateGarmin(data=>{
    const saved=Object.values(data.activities).find(saved=>saved.provider?.id===id);
    if(saved?.sourceHash===activity.sourceHash&&saved.provider.detail.listSignature===item.signature)return;
    return mergeGarminActivity(data,activity,bytes);
  });
}

export async function runGarminLiveTask({id,capability},broker,secret,{
  makeClient=key=>new GarminClient(key),makeLibrary=leasedLibrary,
  report=(kind,status,stage)=>console.warn('Garmin background check',kind,status,stage)
}={}){
  const job=await broker.json('/rest/v1/rpc/take_garmin_live_task',{method:'POST',body:{task_id:id,nonce:capability}});
  if(!job)return;
  const task={task_id:id,worker_lease:job.lease};
  const item=job.item&&{id:job.item.id,signature:job.item.signature};
  const scope='garmin-access:'+broker.config.url+':'+job.owner;
  let result={status:'current',...(item?{item}:{})},client,previousToken,stage='credential';
  try{
    client=makeClient(openGarminKey(job.envelope,job.owner,secret));
    if(job.bearer){
      try{previousToken=openGarminKey(job.bearer,scope,secret);client.token=previousToken;}
      catch(error){if(!(error instanceof GarminKeyError))throw error;}
    }
    stage='provider';
    if(job.kind==='recent'||job.kind==='history')Object.assign(result,await scan(client,job.kind,job.cursor));
    if(job.kind==='fit'&&item)await importRecording(makeLibrary(broker,job,task),client,job.item);
    if(job.kind==='recovery')Object.assign(result,
      await syncGarminRecovery(makeLibrary(broker,job,task),client,localDay(job.timezone||'Australia/Sydney')));
  }catch(error){
    const failure=error instanceof GarminKeyError?{status:'reconnect'}:error instanceof CloudError?{status:'storage'}:
      garminFailure(error,job.kind==='fit'?(error.status===404?'original-pending':'incomplete'):'provider');
    result={...result,...failure};
    if(!['original-pending','rate-limited','reconnect'].includes(failure.status))report(job.kind,failure.status,stage);
  }
  if(client?.token&&client.token!==previousToken&&result.status!=='reconnect')result.bearer=sealGarminKey(client.token,scope,secret);
  await broker.json('/rest/v1/rpc/finish_garmin_live_task',{method:'POST',body:{...task,result}});
}
