import { coachingContent, coachingContext, esc } from './coaching-content.js';
import { privateJson } from './session.js';
import { AI_SHARING_CHANGED, requestAnalysisEnrichment } from './analysis-consent.js';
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

export async function mountCoaching(root,{signal,owner}={}){
 root.classList.add('ai-space');root.id='coaching';
 const heading='h2',title='Your coaching brief';
 root.innerHTML='<'+heading+'>'+title+'</'+heading+'><p role="status">Reading your training…</p>';
 const url='/api/private?route=ai-review';
 let state,busy=false,message='',request=0,lapTimer,lap=0,started=0;
 const active=token=>token===request&&!signal?.aborted&&root.isConnected;
 function render(){
  if(!state||signal?.aborted||!root.isConnected)return;
  const pending=pendingCoaching.has(owner);
  const {review,consent}=state;
  const hint=consent?.enabled===false?'Manage AI data sharing in Account.':review?.evidence?.trainingPlan
   ?'Confirm finished sessions in Workouts to keep your brief current.':'Save workouts and run check-ins to help personalise your brief.';
  root.innerHTML=`<div class="ai-header"><h2>${title}</h2><span class="ai-status">${review?.model?(review.attempt?.gateway?'Ergo coach':'OpenRouter coach'):'Training log'}</span></div>
  ${coachingContent(review)+coachingContext(review,state.coachingSettings)}
  <div class="ai-actions"><p class="ai-feedback-hint">${hint}</p><button class="primary-button" data-ai="generate" type="button">${pending?'Updating analysis…':'Update analysis'}</button><a class="text-button" href="/account#ai-settings">AI data sharing</a></div>
  <p class="ai-message" role="status">${esc(message)}</p>
  ${busy?`<div class="ai-brewing"><div class="ai-track" role="progressbar" aria-label="Preparing coaching analysis"></div>
   <p data-ai-lap>${trackCalls[lap]}</p><span class="ai-elapsed" data-ai-elapsed aria-hidden="true">0 s</span></div>`:''}
  ${!pending?attemptDetails(state.latestAttempt?.attempt??review?.attempt,state.latestAttempt?.attempts??review?.attempts):''}`;
  root.querySelectorAll('[data-ai]').forEach(button=>{
   button.disabled=busy||pending;
   button.addEventListener('click',()=>void act());
  });
 }
 async function load(){const token=++request,next=await privateJson(url);if(active(token)){state=next;render();}}
 async function act(){
  if(busy||pendingCoaching.has(owner))return;
  pendingCoaching.add(owner);
  const token=++request;busy=true;message='';lap=0;started=performance.now();render();
  lapTimer=setInterval(()=>{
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
  }catch(error){if(active(token))message=error.message;}
  finally{
   clearInterval(lapTimer);busy=false;
   pendingCoaching.delete(owner);
   if(owner)dispatchEvent(new CustomEvent('mfa-coaching-settled',{detail:{owner,source:root}}));
   render();
  }
 }
 signal?.addEventListener('abort',()=>clearInterval(lapTimer),{once:true});
 addEventListener('storage',event=>{if(event.key===AI_SHARING_CHANGED)void load().catch(()=>{});},{signal});
 if(owner)addEventListener('mfa-coaching-settled',event=>{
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
