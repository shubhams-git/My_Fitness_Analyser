import { CloudLibrary, SupabaseApi, cloudConfig } from '../cloud/supabase.mjs';
import { GarminCredentials,openGarminKey } from '../cloud/garmin-credentials.mjs';
import { checkGarmin } from '../cloud/garmin-check.mjs';
import { tokenScope } from '../cloud/garmin-queue.mjs';
import { runGarminLiveTask } from '../cloud/garmin-live.mjs';

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const retryable=new Set(['incomplete','original-pending','provider','storage','recovery','rate-limited']);

export async function runGarminDispatch({id,capability},{env=process.env,makeApi=(config,token)=>new SupabaseApi(config,token),check=checkGarmin}={}){
  const config=cloudConfig(env),broker=makeApi(config,null);
  const job=await broker.json('/rest/v1/rpc/take_garmin_dispatch',{method:'POST',body:{dispatch_id:id,nonce:capability}});
  if(!job)return; // duplicate delivery or an expired capability
  let delay=60;
  try{
    const token=openGarminKey(job.envelope,tokenScope(config,job.owner),env.GARMIN_CREDENTIAL_ENCRYPTION_KEY);
    const api=makeApi({...config,owner:job.owner},token);
    const result=await check(api,new CloudLibrary(api),new GarminCredentials(api,env.GARMIN_CREDENTIAL_ENCRYPTION_KEY),
      {force:job.manual,background:true});
    // One committed checkpoint per function invocation. A new dispatch
    // resumes immediately, avoiding a race with the serverless runtime limit.
    delay=result.more||retryable.has(result.status)?result.retryIn:null;
  }catch(error){
    if([401,403,409].includes(error.status))delay=null;
    else throw error;
  }finally{
    await broker.json('/rest/v1/rpc/end_garmin_dispatch',{method:'POST',body:{
      dispatch_id:id,current_lease:job.lease,delay_seconds:delay
    }});
  }
}

export default async function garminWorker(request,response){
  response.setHeader('Cache-Control','no-store');
  if(request.method!=='POST'){response.statusCode=405;response.end();return;}
  let data;
  try{
    data=Buffer.isBuffer(request.body)||typeof request.body==='string'?JSON.parse(request.body.toString()):request.body;
  }catch{}
  if(!uuid.test(data?.id)||!uuid.test(data?.capability)){response.statusCode=400;response.end();return;}
  try{
    if(data.version===2)await runGarminLiveTask(data,new SupabaseApi(cloudConfig()),process.env.GARMIN_CREDENTIAL_ENCRYPTION_KEY);
    else await runGarminDispatch(data);
    response.statusCode=204;
  }catch(error){
    console.warn('Garmin dispatch failed',error.status||'internal');
    response.statusCode=503;
  }
  response.end();
}
