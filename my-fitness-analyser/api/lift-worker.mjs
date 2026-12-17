import {SupabaseApi,cloudConfig} from '../cloud/supabase.mjs';
import {eligibleRoute,freeCompletion,freeProvider,glmRoute,openRouterKeys} from '../cloud/openrouter-analysis.mjs';
import {liftKey,signLift,reconcile,rpc} from '../cloud/lift-records.mjs';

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
export async function reviewLift(api,{job,nonce},{env=process.env,fetcher=fetch}={}){
 if(!uuid.test(job)||!uuid.test(nonce))return;
 const r=await rpc(api,'claim_lift',{task:job,cap:nonce});
 if(!r)return;
 const guard={task:job,token:r.lease};
 let review=null,model=null;
 try{
  const key=liftKey(env);
  if(!key||signLift(key,r.owner,r.id,r.hash,r.input)!==r.signature)throw Error('Invalid signature');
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
