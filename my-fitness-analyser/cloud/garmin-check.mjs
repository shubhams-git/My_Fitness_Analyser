import { GarminClient } from '../prototypes/garmin.mjs';
import { garminFailure, syncGarminRecovery, syncGarminStep } from './garmin-sync.mjs';
import { localDay } from './journal.mjs';
import { CloudError } from './supabase.mjs';
import { GarminKeyError } from './garmin-credentials.mjs';

const checkInterval=90;
const historyInterval=12*3600000;
const recoveryInterval=3600000;

export function publicStatus(job,{busy=false,retryIn=0}={}){
  const {status='checking',lastSuccessAt,changedAt,activityId,imported=0,updated=0}=job;
  return {status:busy?'checking':status,lastSuccessAt,changedAt,activityId,imported,updated,retryIn:busy?5:retryIn,
    more:busy||status==='checking'};
}

export async function checkGarmin(api,library,credentials,{force=false,background=false,clientFactory=key=>new GarminClient(key)}={}){
  if(!credentials)throw new CloudError(409,'Connect Garmin in Account before syncing your account.');
  const acquired=await api.json('/rest/v1/rpc/claim_garmin_check',{method:'POST',body:{force_check:force}});
  const {claimId,job:previous}=acquired;
  if(!claimId)return publicStatus(previous,acquired);

  let job={...previous},retryIn=checkInterval,failure,disconnected=false;
  const started=Date.now();
  if(force||!job.phase||started-Date.parse(job.startedAt)>recoveryInterval){
    job={status:'checking',phase:'activities',startedAt:new Date(started).toISOString(),imported:0,updated:0,
      recoveryAt:job.recoveryAt,lastSuccessAt:job.lastSuccessAt,changedAt:job.changedAt,failures:job.failures,
      refreshRecovery:force,historyAt:job.historyAt,
      recentOnly:background&&!force&&!!job.historyAt&&started-job.historyAt<historyInterval};
  }
  try{
    const key=await credentials.read();
    const client=key?clientFactory(key):null;
    if(!client){
      disconnected=true;
      delete job.phase;
    }else if(job.phase==='recovery'){
      const profiles=await api.json(`/rest/v1/fitness_profiles?owner_id=eq.${api.config.owner}&select=timezone`);
      const anchor=localDay(profiles[0]?.timezone||'Australia/Sydney');
      failure=await syncGarminRecovery(library,client,anchor);
      job.changedAt=new Date().toISOString();
      if(!failure)job.recoveryAt=Date.now();
      else if(failure.status==='recovery')failure.retryAfter=checkInterval;
      delete job.phase;
    }else{
      const result=await syncGarminStep(library,key,{client,offset:job.offset,previousId:job.previousId,
        hadFailures:Boolean(job.activityFailure),background,recentOnly:!!job.recentOnly});
      job.imported+=result.imported;
      job.updated+=result.updated;
      job.activityId??=result.activityId;
      if(result.imported||result.updated)job.changedAt=new Date().toISOString();
      job.activityFailure??=result.failure??(result.failed?{status:'incomplete'}:undefined);
      if(result.nextOffset!==undefined){
        job.offset=result.nextOffset;
        job.previousId=result.previousId;
      }else{
        delete job.phase;
        delete job.offset;
        delete job.previousId;
        if(result.complete){
          job.lastSuccessAt=result.finishedAt;
          if(!job.recentOnly)job.historyAt=Date.now();
          // The full audit also reconciles a lost commit reply. Avoid
          // invalidating all activity pages for each empty quick check.
          if(!job.recentOnly||job.imported||job.updated)job.changedAt=result.finishedAt;
          if(job.refreshRecovery||!job.recoveryAt||started-job.recoveryAt>=recoveryInterval)job.phase='recovery';
        }else failure=result.failure??job.activityFailure??{status:'incomplete'};
        delete job.activityFailure;
      }
    }
  }catch(error){
    failure=error instanceof GarminKeyError?{status:'reconnect'}:
      error instanceof CloudError?{status:'storage'}:garminFailure(error);
    // An uncommitted batch can replay its saved checkpoint. Permission failures
    // restart at the newest page after replacement of the key.
    if(failure.status==='reconnect')delete job.phase;
  }finally{
    if(failure){
      job.status=failure.status;
      job.failures=Math.min((job.failures??0)+1,8);
      retryIn=Math.max(failure.retryAfter||0,
        failure.status==='reconnect'?3600:failure.status==='rate-limited'?300:Math.min(60*2**(job.failures-1),600));
      retryIn=Math.min(retryIn,86400);
    }else{
      job.status=job.phase?'checking':'current';
      retryIn=job.phase?0:checkInterval;
      if(!job.phase)job.failures=0;
    }
    try{
      const saved=await api.json('/rest/v1/rpc/finish_garmin_check',{method:'POST',
        body:{claim:claimId,job,retry_seconds:retryIn}});
      if(!saved)throw new CloudError(503,'The Garmin check could not be confirmed.');
    }catch(error){
      await api.json('/rest/v1/rpc/release_fitness_sync',{method:'POST',body:{claim_id:claimId}}).catch(()=>{});
      throw error;
    }
  }
  if(disconnected)throw new CloudError(409,'Connect Garmin in Account before syncing your account.');
  return publicStatus(job,{retryIn});
}
