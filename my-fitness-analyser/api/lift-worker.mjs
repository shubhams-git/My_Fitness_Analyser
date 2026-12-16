import {SupabaseApi,cloudConfig} from '../cloud/supabase.mjs';
import {trainingRoutes,eligibleRoute} from '../cloud/openrouter-analysis.mjs';
import {liftKey,signLift,reconcile,rpc} from '../cloud/lift-records.mjs';

const schema={type:'object',additionalProperties:false,required:['rows'],properties:{rows:{type:'array',items:{
 type:'object',additionalProperties:false,required:['index','kind'],properties:{index:{type:'integer'},
 kind:{type:'string',enum:['per-hand','external','bodyweight','assistance','unknown']}}
}}}};
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export async function reviewLift(api,{job,nonce},{env=process.env,fetcher=fetch}={}){
 if(!uuid.test(job)||!uuid.test(nonce))return;
 const r=await rpc(api,'claim_lift',{task:job,cap:nonce});
 if(!r)return;
 const guard={task:job,token:r.lease};
 let review=null,model=null;
 try{
  const key=liftKey(env);
  if(!key||signLift(key,r.owner,r.id,r.hash,r.input)!==r.signature)throw Error('Invalid signature');
  const keys=Object.entries(env).filter(([name,v])=>/^OPENROUTER_API_KEY(_[0-9]+)?$/.test(name)&&v?.trim()).map(([,v])=>v.trim());
  if(!keys.length)throw Error('No route');
  const route=trainingRoutes[(r.tries-1)%trainingRoutes.length];
  if(!await eligibleRoute(fetcher,AbortSignal.timeout(6000),route))throw Error('Route unavailable');
  if(!await rpc(api,'lift_allowed',guard))return;
  const response=await fetcher('https://openrouter.ai/api/v1/chat/completions',{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(65000),
   headers:{authorization:'Bearer '+keys[(r.tries-1)%keys.length],'content-type':'application/json'},
   body:JSON.stringify({model:route.model,temperature:0,max_tokens:4096,
    provider:{only:[route.provider],allow_fallbacks:false,data_collection:'deny',require_parameters:true,max_price:{prompt:0,completion:0,request:0}},
    response_format:{type:'json_schema',json_schema:{name:'lift_notation',strict:true,schema}},
    messages:[{role:'system',content:'Classify load notation per row, one-based index in original order. BW means bodyweight. Dumbbells marked each or two DBs are per-hand. Separate assistance from external resistance. A movement index groups rows of one exercise. Use explicit markers on other sets of that movement to resolve abbreviated notation. previousKind is context only, never sufficient alone. Missing, mixed or ambiguous loads are unknown. Never estimate weights or counts.'},
     {role:'user',content:JSON.stringify(r.input.map(({load,reps,unit,checked,equipment,movement,previousKind})=>({load,reps,unit,checked,equipment,movement,previousKind})))}]})
  });
  if(!response.ok)throw Error('Unavailable');
  const result=await response.json();
  if(result.provider?.toLowerCase()!==route.providerName.toLowerCase()||result.model!==route.model||!/^0(?:\.0+)?$/.test(String(result.usage?.cost)))throw Error('Unexpected provider');
  review=reconcile(r.value,r.input,JSON.parse(result.choices[0].message.content));
  model=route.model;
 }catch{ /* The database retries a different free route and preserves parsed measurements. */ }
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
