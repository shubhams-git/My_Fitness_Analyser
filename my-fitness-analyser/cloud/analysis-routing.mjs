import { eligibleRoute, freeCompletion, freeProvider, glmRoute, openRouterKeys } from './openrouter-analysis.mjs';
import { ergoModel, requestErgo } from './vercel-coaching.mjs';

export const analysisRoutes = Object.freeze({
  ergo: { model:ergoModel, provider:'bedrock', gateway:'Vercel AI Gateway' },
  glm: glmRoute,
  intellect: { model:'prime-intellect/intellect-4:free', provider:'primeintellect/mxfp8', providerName:'PrimeIntellect' },
  liquid: { model:'liquid/lfm-3-1.7b:free', provider:'liquid', providerName:'Liquid' }
});
const order={training:['ergo','glm','intellect'],weight:['glm','intellect','ergo'],lift:['glm','liquid','intellect']};
const openRouter='https://openrouter.ai/api/v1';
const explanations={ unavailable:'Approved provider route unavailable.', 'rate-limited':'Provider rate limit reached.',
  timeout:'Provider timed out.', upstream:'Provider request failed.', credits:'Free credits could not be confirmed.',
  receipt:'Gateway credit receipt could not be verified.', incomplete:'Provider response was incomplete.',
  schema:'Response did not match the format.', evidence:'Response failed evidence checks.', cancelled:'Analysis permission or evidence changed.',
  configuration:'No approved credential is available.', cooldown:'Provider cooldown is active.', credential:'Provider credential or policy rejected the request.' };

export function configuredAnalysisRoutes(kind, approved, env){
  const keys=openRouterKeys(env);
  return (order[kind]??[]).filter(id=>approved.includes(id) && (id==='ergo'?
    env.FITNESS_VERCEL_FREE_GATEWAY_VERIFIED==='1'&&env.AI_GATEWAY_API_KEY?.trim():keys.length));
}

export class AnalysisDraftError extends Error {
  constructor(code,field){ super(code); this.code=code; this.field=field; }
}

export function parseAnalysisDraft(content){
  try {return JSON.parse(content);} catch {throw new AnalysisDraftError('schema','json');}
}

export async function attemptAnalysisRoute(id,{payload,decode,ergoMaxTokens=payload.max_tokens,allowed=async()=>true,reserve,env=process.env,
  fetcher=fetch,signal=AbortSignal.timeout(60000),slot=0,ready=async()=>true}){
  const route=analysisRoutes[id],started=performance.now();
  let trace={model:route.model,provider:route.provider,gateway:route.gateway??'OpenRouter',sent:false};
  let retryAfter;
  const finish=(code,value,field)=>({value,retrySeconds:code==='unavailable'?120:code==='rate-limited'?Math.max(30,retryAfter||60):
    code==='timeout'||code==='upstream'?30:0,trace:{...trace,code,...(field?{field}:{}),...(code==='valid'?{}:{error:explanations[code]}),
    elapsedMs:Math.round(performance.now()-started)}});
  const budget=ms=>AbortSignal.any([signal,AbortSignal.timeout(ms)]);
  try {
    if (!await ready(id)) return finish('cooldown');
    if (signal.aborted||!await allowed())return finish('cancelled');
    let content;
    if (id==='ergo'){
      const result=await requestErgo({key:env.AI_GATEWAY_API_KEY?.trim(),billingVerified:env.FITNESS_VERCEL_FREE_GATEWAY_VERIFIED==='1',
        fetcher,allowed,signal,requestTimeout:40000,maxTokens:ergoMaxTokens,reasoning:'low',
        messages:payload.messages,responseFormat:payload.response_format,
        reserve:async (available,maximum)=>{const ok=await reserve(id,available,maximum);trace.sent=ok;return ok;}});
      const {error,retryAfter:delay,...info}=result.attempt;
      retryAfter=delay;
      Object.assign(trace,info);
      if (error){
        const code=trace.httpStatus===429?'rate-limited':trace.httpStatus===402?'credits':trace.httpStatus>=500?'upstream':
          [401,403].includes(trace.httpStatus)?'credential':
          /receipt|bounded credit cost/.test(error)?'receipt':/credit|pricing/.test(error)?'credits':/changed/.test(error)?'cancelled':
          /timed out/.test(error)?'timeout':/complete response/.test(error)?'incomplete':'unavailable';
        return finish(code);
      }
      content=result.content;
    }else{
      const keys=openRouterKeys(env);
      if (!keys.length)return finish('configuration');
      if (!await eligibleRoute(fetcher,budget(5000),route))return finish('unavailable');
      if (signal.aborted||!await reserve(id))return finish('cancelled');
      trace.sent=true;
      const response=await fetcher(openRouter+'/chat/completions',{method:'POST',redirect:'error',signal:budget(30000),
        headers:{authorization:'Bearer '+keys[slot%keys.length],'content-type':'application/json'},
        body:JSON.stringify({...payload,model:route.model,provider:freeProvider(route),...(route.reasoning?{reasoning:route.reasoning}:{})})});
      trace.httpStatus=response.status;
      const header=response.headers.get('retry-after');
      if(header)retryAfter=/^\d+$/.test(header)?Number(header):Math.ceil((Date.parse(header)-Date.now())/1000);
      if(!response.ok)return finish(response.status===429?'rate-limited':response.status===402?'credits':response.status>=500?'upstream':
        [401,403].includes(response.status)?'credential':response.status===400?'configuration':'unavailable');
      const result=await response.json();
      const count=value=>Number.isSafeInteger(value)&&value>=0?value:null;
      trace.inputTokens=count(result.usage?.prompt_tokens);
      trace.outputTokens=count(result.usage?.completion_tokens);
      trace.reasoningTokens=count(result.usage?.completion_tokens_details?.reasoning_tokens);
      content=freeCompletion(result,route);
      if(content===null)return finish('incomplete');
    }
    const value=decode(content);
    return finish('valid',value);
  }catch(error){
    if(error instanceof AnalysisDraftError)return finish(error.code,undefined,error.field);
    return finish(signal.aborted||error.name==='TimeoutError'||error.name==='AbortError'?'timeout':'upstream');
  }
}
