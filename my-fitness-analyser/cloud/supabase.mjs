import { LocalLibrary,validateFeedback,decodeActivity } from '../prototypes/library.mjs';
import { createHash } from 'node:crypto';
import { activityEvidence,ownerRows } from './activities.mjs';

export const emptyLibrary=()=>({schemaVersion:1,activities:{},feedback:{},originals:{}});
async function parallelRead(items,read,limit=4){
 let next=0,failure;
 await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(!failure&&next<items.length){const item=items[next++];try{await read(item);}catch(error){failure??=error;}}}));
 if(failure)throw failure;
}
export class CloudError extends Error { constructor(status,message){super(message);this.status=status;} }
export function cloudConfig(env=process.env){
  const {SUPABASE_URL:url,SUPABASE_ANON_KEY:key,APP_ORIGIN:origin}=env;
  if(!url||!key||!origin)throw new CloudError(503,'Private hosting is not configured yet.');
  let role;try{role=JSON.parse(Buffer.from(key.split('.')[1]||'','base64url').toString()).role;}catch{}
  if(key.startsWith('sb_secret_')||role==='service_role')throw new CloudError(503,'Use the Supabase publishable or anon key, not a privileged key.');
  if(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url))throw new CloudError(503,'Private hosting configuration needs attention.');
  const parsed=new URL(origin);if(parsed.origin!==origin||(parsed.protocol!=='https:'&&!['127.0.0.1','localhost'].includes(parsed.hostname))||(env.VERCEL&&parsed.protocol!=='https:'))throw new CloudError(503,'Set the private app HTTPS origin.');
  return {url,key,origin,memberAccounts:env.FITNESS_MEMBER_ACCOUNTS==='1'};
}

export class SupabaseApi {
  constructor(config,token,{fetcher=fetch,retryReads=false}={}){
    this.config=config;
    this.token=token;
    this.fetcher=fetcher;
    this.retryReads=retryReads;
  }
  async request(path,{method='GET',body,headers={},signal}={}){
    const options={method,redirect:'error',headers:{
      apikey:this.config.key,...(this.token?{Authorization:`Bearer ${this.token}`}:{}),
      ...(body!==undefined?{'Content-Type':'application/json'}:{}),...headers
    },...(body!==undefined?{body:typeof body==='string'||body instanceof Uint8Array?body:JSON.stringify(body)}:{})};
    const send=ms=>{
      const timeout=AbortSignal.timeout(ms);
      return this.fetcher(this.config.url+path,{...options,signal:signal?AbortSignal.any([signal,timeout]):timeout});
    };
    const retry=this.retryReads&&method==='GET';
    try{
      if(retry){
        let first;
        try{first=await send(8000);}catch{ /* Retry one transient connection failure. */ }
        if(first&&![502,503,504].includes(first.status))return first;
        await first?.body?.cancel().catch(()=>{});
        await new Promise(resolve=>setTimeout(resolve,250));
      }
      return await send(retry?14000:30000);
    }catch{
      throw new CloudError(503,'The private data service could not be reached.');
    }
  }
  async json(path,options){const response=await this.request(path,options);if(!response.ok)throw new CloudError(response.status===401?401:503,'The private data request could not complete.');return response.status===204?null:response.json();}
}

// Uses the signed-in user's token and RLS, never a service-role key.
export class CloudLibrary extends LocalLibrary {
  constructor(api){super(null);this.api=api;this.owner=api.config.owner;}
  async snapshot(){const rows=await this.api.json(`/rest/v1/fitness_libraries?owner_id=eq.${this.owner}&select=revision,state`);if(!Array.isArray(rows))throw new CloudError(503,'The private library could not be read.');return rows[0]||{revision:0,state:emptyLibrary()};}
  async garminRecords({compact=false}={}){
    if(!this.api.config.memberAccounts)return [];
    return ownerRows(this.api,'fitness_garmin_recordings','activity_id,source_hash,feedback,'+(compact?'summary':'recording'),'order=activity_id');
  }
  mergeGarminRecords(data,rows){
    for(const row of rows){
      const activity=row.recording??row.summary;
      if(activity)data.activities[row.activity_id]=activity;
      else delete data.activities[row.activity_id];
      if(row.feedback)data.feedback[row.activity_id]=row.feedback;
      else delete data.feedback[row.activity_id];
      if(row.source_hash)data.originals[row.source_hash]={key:`${this.owner}/originals/${row.source_hash}.fit`};
    }
  }
  async read({activityId}={}){
    const compact=activityId!==undefined;
    const [snapshot,evidence,recordings,metadata]=await Promise.all([this.snapshot(),activityEvidence(this.api),this.garminRecords({compact}),
      this.api.config.memberAccounts?this.api.json('/rest/v1/rpc/garmin_live_metadata'):null]);
    const data={...structuredClone(snapshot.state),...metadata};
    this.mergeGarminRecords(data,recordings);
    data.activityAliases={};
    for(const activity of evidence.activities){
      for(const alias of activity.legacyAliases){data.activityAliases[alias]=activity.id;if(!data.feedback[activity.id]&&data.feedback[alias])data.feedback[activity.id]={...data.feedback[alias],revision:0};delete data.activities[alias];delete data.feedback[alias];}
      data.activities[activity.id]=activity;
    }
    Object.assign(data.feedback,evidence.feedback);
    data.activities=Object.fromEntries(Object.entries(data.activities).filter(([,a])=>!a.synthetic&&a.date>='2026-07-01'));
    if(compact){
      const selected=activityId||Object.values(data.activities).sort((a,b)=>(b.date||'').localeCompare(a.date||'')||
        (b.time||'').localeCompare(a.time||'')||a.id.localeCompare(b.id))[0]?.id;
      if(recordings.some(row=>row.activity_id===selected&&row.summary)){
        const [row]=await ownerRows(this.api,'fitness_garmin_recordings','recording','activity_id=eq.'+encodeURIComponent(selected));
        if(row?.recording)data.activities[selected]=row.recording;
      }
    }
    return data;
  }
  async save(id,draft){
    const legacy=typeof id==='string'&&/^fit-[0-9a-f]{64}$/.test(id);
    if(!legacy&&(typeof id!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)))throw new CloudError(404,'Activity was not found.');
    let value;
    try{value=validateFeedback(draft);}catch(error){throw new CloudError(400,error.message);}
    const expected=Number(draft.revision||0);
    if(!Number.isSafeInteger(expected)||expected<0)throw new CloudError(400,'Reload this check-in before saving.');
    const rpc=legacy?(this.api.config.memberAccounts?'save_garmin_live_feedback':'save_legacy_activity_feedback'):'save_activity_feedback';
    const response=await this.api.request('/rest/v1/rpc/'+rpc,{method:'POST',body:{target_activity:id,expected_revision:expected,new_state:value}});
    if([403,404].includes(response.status))throw new CloudError(response.status,'This session could not be found in your private record.');
    if(response.status===409)throw new CloudError(409,'Your check-in changed on another device. Reload before saving.');
    if(!response.ok)throw new CloudError(503,'Your check-in could not be saved. Please retry.');
    return {...value,revision:Number(await response.json())};
  }
  async coachingSettings(){
    const rows=await this.api.json('/rest/v1/fitness_libraries?select=event:state->coachingPreferences->event,hrSource:state->coachingPreferences->>hrSource');
    return rows[0]??{event:null,hrSource:null};
  }
  async saveCoachingSetting(key,value){
    const response=await this.api.request('/rest/v1/rpc/save_coaching_preference',{method:'POST',body:{preference:key,new_value:value}});
    if(!response.ok)throw new CloudError(503,'This setting could not be saved. Please retry.');
  }
  async import(bytes,...args){
    const activity=decodeActivity(bytes);
    if(activity.date<'2026-07-01')throw new CloudError(400,'This app currently keeps activity history from July 2026 onwards.');
    if(this.api.config.memberAccounts){
      const [existing]=await ownerRows(this.api,'fitness_garmin_recordings','recording','source_hash=eq.'+activity.sourceHash);
      if(existing)return {activity:existing.recording,duplicate:true};
    }
    return super.import(bytes,...args);
  }
  async storeOriginals(originals,{signal}={}){
    await parallelRead(Object.entries(originals),async ([hash,original])=>{
      if(typeof original!=='string')return;
      const bytes=Buffer.from(original,'base64');
      if(createHash('sha256').update(bytes).digest('hex')!==hash)throw new CloudError(400,'An original file hash did not match.');
      const key=`${this.owner}/originals/${hash}.fit`,path='/storage/v1/object/fitness-private/'+key;
      const upload=await this.api.request(path,{method:'POST',body:bytes,headers:{'Content-Type':'application/octet-stream','x-upsert':'false'},signal})
        .catch(()=>{throw new CloudError(503,'Private file storage did not respond while saving a FIT recording. Try syncing again.');});
      if(!upload.ok){
        const existing=await this.api.request(path,{signal});
        if(!existing.ok||createHash('sha256').update(Buffer.from(await existing.arrayBuffer())).digest('hex')!==hash)
          throw new CloudError(503,'An original file could not be saved.');
      }
      originals[hash]={key};
    });
  }
  async garminSnapshot({signal}={}){
    return await this.api.json('/rest/v1/rpc/garmin_sync_snapshot',{method:'POST',body:{},signal})
      .catch(()=>{throw new CloudError(503,'The saved Garmin activity index could not be read. Try syncing again.');})
      ??{revision:0,state:emptyLibrary()};
  }
  async mutateGarmin(fn,initialSnapshot){
    const signal=AbortSignal.timeout(95000);
    const changes=(before,after)=>Object.fromEntries(Object.entries(after).filter(([key,value])=>before[key]!==value));
    const removed=(before,after)=>Object.keys(before).filter(key=>!Object.hasOwn(after,key));
    for(let attempt=0;attempt<4;attempt++){
      const {revision,state}=attempt===0&&initialSnapshot?initialSnapshot:await this.garminSnapshot({signal});
      const data={...state,activities:{...state.activities},feedback:{...state.feedback},originals:{...state.originals}};
      const result=await fn(data);
      const originals=changes(state.originals,data.originals);
      const batch={changed_activities:changes(state.activities,data.activities),removed_activities:removed(state.activities,data.activities),
        changed_feedback:changes(state.feedback,data.feedback),removed_feedback:removed(state.feedback,data.feedback),
        new_originals:originals,sync_metadata:Object.fromEntries(['garminSync','garminRecovery','garminHeartProfile']
          .filter(key=>data[key]!==state[key]).map(key=>[key,data[key]]))};
      if(!Object.values(batch).some(value=>Object.keys(value).length))return result;
      await this.storeOriginals(originals,{signal});
      const response=await this.api.request('/rest/v1/rpc/commit_garmin_sync_batch',{method:'POST',signal,body:{
        expected_revision:revision,...batch
      }}).catch(()=>{throw new CloudError(503,'The database did not respond while saving Garmin activities. Try syncing again.');});
      if(response.ok)return result;
      if(response.status!==409)throw new CloudError(503,'The Garmin activities could not be saved. Try syncing again.');
    }
    throw new CloudError(409,'Another save is in progress. Please retry.');
  }
  async mutate(fn){
    for(let attempt=0;attempt<4;attempt++){
      const {revision,state}=await this.snapshot(),data=structuredClone(state),result=await fn(data);
      await this.storeOriginals(data.originals);
      const response=await this.api.request('/rest/v1/rpc/commit_fitness_library',{method:'POST',body:{expected_revision:revision,new_state:data}});
      if(response.ok)return result;
      // Serialization conflict: re-read and reapply this operation, never overwrite.
      if(response.status!==409)throw new CloudError(503,'The private library could not be saved.');
    }
    throw new CloudError(409,'Another save is in progress. Please retry.');
  }
  async exportBackup(){
    const [snapshot,recordings,metadata]=await Promise.all([this.snapshot(),this.garminRecords(),
      this.api.config.memberAccounts?this.api.json('/rest/v1/rpc/garmin_live_metadata'):null]);
    const backup={...structuredClone(snapshot.state),...metadata};
    this.mergeGarminRecords(backup,recordings);
    const before=await ownerRows(this.api,'journal_heads');
    for(const [hash,original]of Object.entries(backup.originals)){const response=await this.api.request('/storage/v1/object/fitness-private/'+original.key);if(!response.ok)throw new CloudError(503,'A backup original could not be read.');backup.originals[hash]=Buffer.from(await response.arrayBuffer()).toString('base64');}
    const tables={};await parallelRead(['activities','activity_sources','source_accounts','raw_assets','activity_source_assets','activity_segments','activity_feedback','ingestion_runs','ingestion_items','record_changes','fitness_profiles','screenshot_submissions','ai_preferences','ai_consent_events','training_zone_versions','training_goal_versions','analysis_reports','body_measurements','journal_sessions','journal_imports','journal_heads','journal_mutations','strength_entries','weight_ai_preferences','weight_ai_consent_events','weight_analysis_reports'],async table=>{tables[table]=await ownerRows(this.api,table);});
    const assets=[...new Map([...tables.raw_assets,...tables.screenshot_submissions,...tables.journal_imports].map(asset=>[asset.sha256,asset])).values()];
    const originals={};await parallelRead(assets,async asset=>{const response=await this.api.request('/storage/v1/object/fitness-private/'+asset.object_key);if(!response.ok)throw new CloudError(503,'A source original could not be exported.');const bytes=Buffer.from(await response.arrayBuffer());if(createHash('sha256').update(bytes).digest('hex')!==asset.sha256)throw new CloudError(503,'An archived original failed verification.');originals[asset.sha256]=bytes.toString('base64');});
    const after=await ownerRows(this.api,'journal_heads'),revision=rows=>String(rows[0]?.revision||0);
    if(revision(before)!==revision(after)||revision(tables.journal_heads)!==revision(after))throw new CloudError(409,'Your journal changed while preparing the backup. Please export again.');
    return {schemaVersion:2,kind:'fitness-private-evidence-backup',ownerId:this.owner,exportedAt:new Date().toISOString(),legacy:backup,tables,originals};
  }
  async restore(backup,...args){if(backup?.schemaVersion===2)throw new CloudError(409,'This evidence archive needs a reviewed database restore. Your existing records are unchanged.');return super.restore(backup,...args);}
}
