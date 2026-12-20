import {SupabaseApi,cloudConfig} from '../cloud/supabase.mjs';
import {eligibleRoute,freeCompletion,freeProvider,glmRoute,openRouterKeys} from '../cloud/openrouter-analysis.mjs';
import {liftKey,signLift,reconcile,rpc,unresolvedLiftRows} from '../cloud/lift-records.mjs';
import {AnalysisDraftError,attemptAnalysisRoute,configuredAnalysisRoutes,parseAnalysisDraft} from '../cloud/analysis-routing.mjs';

const schema={type:'object',additionalProperties:false,required:['rows'],properties:{rows:{type:'array',items:{
 type:'object',additionalProperties:false,required:['index','kind'],properties:{index:{type:'integer'},
 kind:{type:'string',enum:['per-hand','external','bodyweight','assistance','unknown']}}
}}}};
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export function liftReviewPayload(input){
 return {model:glmRoute.model,temperature:0,max_tokens:4096,reasoning:glmRoute.reasoning,
  provider:freeProvider(glmRoute),
  response_format:{type:'json_schema',json_schema:{name:'lift_notation',strict:true,schema}},
  messages:[{role:'system',content:`Read the athlete’s lifting shorthand so the app can compare sets on the same basis. Return one kind for each input row in order, using one-based indices. Decide what the recorded number represents.
Use per-hand for an explicit load per dumbbell, as in "2 x 12 kg db". Use external for a total barbell or machine load, assistance for counterweight, and bodyweight for unweighted BW. A movement index groups one exercise: another set in that movement can clarify an abbreviation when its wording demonstrates the same convention. previousKind is a hint. Where notation is missing, conflicting or genuinely ambiguous, use unknown. Keep recorded measurements intact. Return the schema only.`},
   {role:'user',content:JSON.stringify(input.map(({load,reps,unit,checked,equipment,movement,previousKind})=>({load,reps,unit,checked,equipment,movement,previousKind})))}]};
}

export function liftAnalysisRequest(value,input){
 const rows=unresolvedLiftRows(value,input),selected=new Set(rows.map(row=>row.index));
 const decode=content=>{
  const picks=parseAnalysisDraft(content)?.rows;
  if(!Array.isArray(picks)||picks.length!==rows.length||new Set(picks.map(pick=>pick?.index)).size!==rows.length||
     picks.some(pick=>!selected.has(pick?.index)))throw new AnalysisDraftError('schema','rows');
  const byIndex=new Map(picks.map(pick=>[pick.index,pick]));
  try{return reconcile(value,input,{rows:input.map((_,i)=>byIndex.get(i+1)??{index:i+1,kind:'unknown'})});}
  catch{throw new AnalysisDraftError('evidence','notation');}
 };
 const payload={max_tokens:1200,response_format:{type:'json_schema',json_schema:{name:'lift_notation',strict:true,schema}},
  messages:[{role:'system',content:'Classify the recorded load for each supplied index. Use only the given notation, equipment and whether another set explicitly records a per-hand load. previousKind is a hint. Preserve uncertain values as unknown. Return each input index exactly once.'},
    {role:'user',content:JSON.stringify(rows)}]};
 return {rows,payload,decode};
}

async function reviewUnresolved(api,r,guard,policy,{env,fetcher}){
 const {rows,payload,decode}=liftAnalysisRequest(r.value,r.input);
 const finish=(route_id,trace,review,terminal,retry_seconds=0)=>rpc(api,'finish_lift_analysis',{
  ...guard,route_id,trace:trace?JSON.parse(JSON.stringify(trace)):null,review,terminal,retry_seconds});
 const routes=configuredAnalysisRoutes('lift',policy.routes,env).filter(route=>!policy.reserved.includes(route));
 let remaining=2-policy.reserved.length;
 for(const route of rows.length?routes:[]){
  const budget=Date.parse(policy.deadline)-Date.now()-1500;
  if(remaining<=0||budget<2500)break;
  const result=await attemptAnalysisRoute(route,{payload,decode,env,fetcher,
    ready:route_id=>rpc(api,'analysis_route_ready',{route_id}),
    reserve:route_id=>rpc(api,'reserve_lift_analysis',{...guard,route_id}),
    slot:r.tries-1,signal:AbortSignal.timeout(Math.min(37000,budget))});
  if(result.trace.sent)remaining--;
  const ok=await finish(route,result.trace,result.value??null,Boolean(result.value),result.retrySeconds);
  if(!ok||result.value)return;
 }
 await finish(null,null,null,true);
}
export async function reviewLift(api,{job,nonce},{env=process.env,fetcher=fetch}={}){
 if(!uuid.test(job)||!uuid.test(nonce))return;
 const r=await rpc(api,'claim_lift',{task:job,cap:nonce});
 if(!r)return;
 const guard={task:job,token:r.lease};
 let review=null,model=null;
 try{
  const key=liftKey(env);
  if(!key||signLift(key,r.owner,r.id,r.hash,r.input)!==r.signature)throw Error('Invalid signature');
  if(/^[a-f0-9]{64}$/i.test(env.ANALYSIS_JOB_SIGNING_KEY||env.GARMIN_CREDENTIAL_ENCRYPTION_KEY||'')){
   const policy=await rpc(api,'lift_analysis_policy',guard);
   if(policy?.mode==='durable')return reviewUnresolved(api,r,guard,policy,{env,fetcher});
   if(policy?.mode!=='legacy')return rpc(api,'finish_lift_analysis',{...guard,route_id:null,trace:null,review:null,terminal:true});
  }
  const keys=openRouterKeys(env);
  if(!keys.length)throw Error('No route');
  if(!await eligibleRoute(fetcher,AbortSignal.timeout(5000),glmRoute))throw Error('Route unavailable');
  if(!await rpc(api,'lift_allowed',guard))return;
  const response=await fetcher('https://openrouter.ai/api/v1/chat/completions',{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(45000),
   headers:{authorization:'Bearer '+keys[(r.tries-1)%keys.length],'content-type':'application/json'},
   body:JSON.stringify(liftReviewPayload(r.input))
  });
  if(!response.ok)throw Error('Unavailable');
  const content=freeCompletion(await response.json(),glmRoute);
  if(content===null)throw Error('Invalid free model response');
  review=reconcile(r.value,r.input,JSON.parse(content));
  model=glmRoute.model;
 }catch{ /* The database retries and preserves parsed measurements. */ }
 await rpc(api,'finish_lift',{...guard,review,route:model});
}
export default async function worker(req,res){
 res.setHeader('Cache-Control','no-store');
 if(req.method!=='POST'){res.statusCode=405;res.end();return;}
 try{
  const body=typeof req.body==='string'||Buffer.isBuffer(req.body)?JSON.parse(req.body.toString()):req.body;
  await reviewLift(new SupabaseApi(cloudConfig(),null),body||{});
  res.statusCode=204;
 }catch{res.statusCode=503;}
 res.end();
}
