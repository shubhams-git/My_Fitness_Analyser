import { coachingContent, coachingContext, esc } from './coaching-content.js';
import { privateJson } from './session.js';
import { ERGO_TRAINING_DISCLOSURE, requestAnalysisEnrichment } from './analysis-consent.js';
export { coachingContent, formatFact } from './coaching-content.js';

const trackCalls = ['Reading your training log…', 'Comparing the plan with recorded sessions…',
 'Checking sleep, HRV and steps…', 'Preparing your next step…'];
const tokenCount = value => Number.isSafeInteger(value) ? value.toLocaleString('en-AU') : 'Unavailable';
const creditCost = value => Number.isFinite(value) ? `US$${value.toFixed(9)}` : 'Unavailable';
const pendingCoaching = new Set();

function attemptDetails(attempt, attempts){
 if(!attempt?.model)return '';
 const rows=[
  ['Model',attempt.model],
  ...(attempt.gateway?[['Gateway',attempt.gateway],['Gateway credits used',creditCost(attempt.creditCostUsd)]]:[]),
  ...(attempt.provider?[['Provider',attempt.provider]]:[]),
  ['Provider time',Number.isFinite(attempt.elapsedMs)?(attempt.elapsedMs/1000).toFixed(1)+' s':'Unavailable'],
  ['Input tokens',tokenCount(attempt.inputTokens)],
  ['Output tokens',tokenCount(attempt.outputTokens)],
  ...(Number.isSafeInteger(attempt.reasoningTokens)?[['Of which reasoning',tokenCount(attempt.reasoningTokens)]]:[]),
  ...(attempt.httpStatus?[['HTTP status',attempt.httpStatus]]:[])
 ];
 return `<details class="ai-evidence ai-request"><summary>API request details</summary><dl class="ai-proof">
  ${rows.map(([label,value])=>`<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>
  ${attempts?.length>1?`<ol class="ai-attempts">${attempts.map(entry=>
    `<li>${esc(entry.model)} · ${esc(entry.error || 'Valid brief')}${entry.gateway && entry.httpStatus ?
      ` · ${esc(tokenCount(entry.inputTokens))} input · ${esc(tokenCount(entry.outputTokens))} output · ${esc(creditCost(entry.creditCostUsd))}` : ''}</li>`).join('')}</ol>`:''}</details>`;
}

export async function mountCoaching(root,{settings=false,signal,owner}={}){
 root.classList.add('ai-space');root.id=settings?'ai-settings':'coaching';
 const heading=settings?'h3':'h2',title=settings?'Training analysis':'Your coaching brief';
 root.innerHTML='<'+heading+'>'+title+'</'+heading+'><p role="status">Reading your training…</p>';
 const url='/api/private?route=ai-review';
 let state,busy=false,message='',request=0,lapTimer,lap=0,started=0;
 const active=token=>token===request&&!signal?.aborted&&root.isConnected;
 function render(){
  if(!state||signal?.aborted||!root.isConnected)return;
  const pending=!settings&&pendingCoaching.has(owner);
  const {review,consent}=state,enabled=consent?.enabled===true;
  const ergo=state.ergoConfigured||consent?.disclosureVersion===ERGO_TRAINING_DISCLOSURE;
  root.innerHTML=`<div class="ai-header"><${heading}>${title}</${heading}><span class="ai-status">${settings?(enabled?'Sharing on':'Sharing off'):review?.model?(review.attempt?.gateway?'Ergo coach':'OpenRouter coach'):'Training log'}</span></div>
  ${settings?`<details class="ai-sharing" open><summary>What is shared for Training analysis?</summary>
    ${consent?.needsReview?'<p><strong>Sharing is paused.</strong> Review the updated notice to include your Stride plan and automatic set analysis.</p>':''}
    <p><strong>When you update your brief</strong>, we share your weekly plan, 14 days of workout summaries, recent runs and splits, structured check-ins, goals, event name, zones and recovery measurements with ${ergo?'Vercel AI Gateway and Amazon Bedrock, or OpenRouter and its model providers when Ergo is unavailable':'OpenRouter and the model providers used for the brief'}. Your account name, GPS routes and notes stay private.</p>
    <p><strong>When you open the app or save a workout</strong>, strength logs can be analysed in the background. OpenRouter and its providers receive coded weights, reps, equipment types and set details. We store the results for Progress and coaching. Requests require zero pricing and deny provider data collection.</p>
    <p>Turning sharing off stops new requests. You can still see your training log and a brief based on it.</p></details>
    ${state.routes?.length||state.ergoConfigured?`<details class="ai-evidence ai-models"><summary>Coaching models</summary>
     ${ergo?'<p>Amazon Ergo via Vercel AI Gateway is first when enabled and covered by free credits.</p>':''}
     <p>OpenRouter options are checked for zero pricing before use.</p>
     ${state.routes?.length?`<ul>${state.routes.map(model=>`<li>${esc(model)}</li>`).join('')}</ul>`:''}</details>`:''}
    <button class="secondary-button" data-ai="sharing" type="button">${enabled?'Turn AI sharing off':ergo?'Allow Training AI sharing':'Allow OpenRouter sharing'}</button>
    ${enabled&&ergo&&!consent.ergoSharing?'<button class="secondary-button" data-ai="allow-ergo" type="button">Allow Ergo sharing</button>':''}`:coachingContent(review)+coachingContext(review,state.coachingSettings)+`<div class="ai-actions"><p class="ai-feedback-hint">${consent?.needsReview?'Review the updated sharing notice in AI settings.':review?.evidence?.trainingPlan?'Confirm finished sessions in Workouts to keep your brief current.':'Save workouts and run check-ins to help personalise your brief.'}</p><button class="primary-button" data-ai="generate" type="button">${pending?'Updating analysis…':'Update analysis'}</button><a class="text-button" href="/account#ai-settings">AI settings</a></div>`}
  <p class="ai-message" role="status">${esc(message)}</p>
  ${busy&&!settings?`<div class="ai-brewing"><div class="ai-track" role="progressbar" aria-label="Preparing coaching analysis"></div>
   <p data-ai-lap>${trackCalls[lap]}</p><span class="ai-elapsed" data-ai-elapsed aria-hidden="true">0 s</span></div>`:''}
  ${!settings&&!pending?attemptDetails(state.latestAttempt?.attempt??review?.attempt,state.latestAttempt?.attempts??review?.attempts):''}`;
  root.querySelectorAll('[data-ai]').forEach(button=>{
   button.disabled=busy||pending;
   button.addEventListener('click',()=>void act(button.dataset.ai));
  });
 }
 async function load(){const token=++request,next=await privateJson(url+(settings?'&view=settings':''));if(active(token)){state=next;render();}}
 async function act(action){
  if(busy||action==='generate'&&pendingCoaching.has(owner))return;
  if(action==='generate')pendingCoaching.add(owner);
  const token=++request;busy=true;message='';lap=0;started=performance.now();render();
  if(action==='generate')lapTimer=setInterval(()=>{
   if(!active(token))return;
   const seconds=Math.floor((performance.now()-started)/1000);
   const nextLap=Math.min(Math.floor(seconds/8),trackCalls.length-1);
   const label=root.querySelector('[data-ai-lap]');
   if(label&&nextLap!==lap)label.textContent=trackCalls[nextLap];
   lap=nextLap;
   const elapsed=root.querySelector('[data-ai-elapsed]');
   if(elapsed)elapsed.textContent=seconds+' s';
  },1000);
  try{
   if(action==='sharing'||action==='allow-ergo'){
    const consent=await privateJson('/api/private?route=ai-consent',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({enabled:action==='allow-ergo'||state.consent.enabled!==true,disclosureVersion:state.consent.disclosureVersion})});
    if(active(token)){state={...state,consent};message='Sharing preference saved.';try{localStorage.setItem('mfa-ai-preference-changed',String(Date.now()));}catch{}}
   }else{
    const next=await privateJson(url,{method:'POST',keepalive:true});
    if(token!==request)return;
    state=next;
    if(!next.canEnhance){
     message=next.blocked||'Your coaching brief is up to date.';
     return;
    }
    render();
    const addition=await requestAnalysisEnrichment(privateJson,url,next.review,true);
    if(!active(token))return;
    if(addition?.report&&addition.evidenceHash===next.review.report.evidenceHash){
     state={...state,review:{...state.review,...addition}};
     message='Coaching brief ready.';
    }else{
     state={...state,latestAttempt:addition};
     message=addition?.attempt?.error||'The coaching response was unavailable. Update analysis to try again.';
    }
   }
  }catch(error){if(active(token))message=error.message;}
  finally{
   clearInterval(lapTimer);busy=false;
   if(action==='generate'){
    pendingCoaching.delete(owner);
    if(owner)dispatchEvent(new CustomEvent('mfa-coaching-settled',{detail:{owner,source:root}}));
   }
   render();
  }
 }
 signal?.addEventListener('abort',()=>clearInterval(lapTimer),{once:true});
 addEventListener('storage',event=>{if(event.key==='mfa-ai-preference-changed')void load().catch(()=>{});},{signal});
 if(!settings&&owner)addEventListener('mfa-coaching-settled',event=>{
  if(event.detail.owner===owner&&event.detail.source!==root){render();void load().catch(()=>{});}
 },{signal});
 async function open(){
  try{await load();}catch(error){
   if(signal?.aborted||!root.isConnected)return;
   root.innerHTML='<'+heading+'>'+title+'</'+heading+'><p role="status">'+esc(error.message)+'</p><button class="text-button" type="button">Try again</button>';
   root.querySelector('button')?.addEventListener('click',open,{once:true});
  }
 }
 await open();
}
