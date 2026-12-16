import { CloudError } from './supabase.mjs';
import { sealGarminKey } from './garmin-credentials.mjs';
import { publicStatus } from './garmin-check.mjs';

// A dispatch is scoped to this member, project and purpose. No refresh token,
// Garmin key or privileged database credential is copied into the queue.
export const tokenScope=(config,owner)=>'dispatch:'+config.url+':'+owner;
export async function queueGarmin(api,credentials,{force=false,observe=false}={}){
  if(!credentials)throw new CloudError(409,'Connect Garmin in Account before syncing your account.');
  // authorize() has verified this access token. Read its expiry solely to
  // bound retention, never to determine who owns the job.
  let expiry;
  try{expiry=JSON.parse(Buffer.from(api.token.split('.')[1],'base64url').toString()).exp;}catch{}
  if(!Number.isSafeInteger(expiry)||expiry*1000<=Date.now())throw new CloudError(503,'Renewing Garmin access. Try again shortly.');
  const sealed=sealGarminKey(api.token,tokenScope(api.config,api.config.owner),credentials.secret);
  const state=await api.json('/rest/v1/rpc/request_garmin_dispatch',{method:'POST',body:{
    sealed, valid_to:new Date(expiry*1000).toISOString(),force_check:force,observe_only:observe
  }});
  if(state?.disconnected)throw new CloudError(409,'Connect Garmin in Account before syncing your account.');
  if(!state?.job)throw new CloudError(503,'The Garmin queue could not be confirmed.');
  const result=publicStatus(state.job,state);
  result.pending=!!state.pending;
  if(state.busy){
    result.phase=state.queued?'queued':state.job.phase==='recovery'?'recovery':
      state.job.offset?'history':'activities';
    result.retryIn=result.phase==='history'?6:3;
  }
  return result;
}
