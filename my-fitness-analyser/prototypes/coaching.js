import { coachingContent, coachingContext, esc } from './coaching-content.js';
import { privateJson } from './session.js';
import { AI_SHARING_CHANGED, analysisPending, analysisStatusMessage, observeAnalysisRefresh, requestAnalysisEnrichment } from './analysis-consent.js';
export { coachingContent, formatFact } from './coaching-content.js';

const tokenCount = value => Number.isSafeInteger(value) ? value.toLocaleString('en-AU') : 'Unavailable';
const creditCost = value => Number.isFinite(value) ? `US$${value.toFixed(9)}` : 'Unavailable';
const pendingCoaching = new Set();

function attemptDetails(attempt, attempts){
 if(!attempt?.model)return '';
 const rows=[
  ['Model',attempt.model],
  ...(attempt.gateway?[['Gateway',attempt.gateway],['Gateway credits used',creditCost(attempt.creditCostUsd)]]:[]),
  ...(attempt.provider?[['Provider',attempt.provider]]:[]),
  ...(attempt.sent===false?[['Request','Skipped before inference']]:[
   ['Provider time',Number.isFinite(attempt.elapsedMs)?(attempt.elapsedMs/1000).toFixed(1)+' s':'Unavailable'],
   ['Input tokens',tokenCount(attempt.inputTokens)],['Output tokens',tokenCount(attempt.outputTokens)]
  ]),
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
 let state,busy=false,message='',request=0;
 const active=token=>token===request&&!signal?.aborted&&root.isConnected;
 function render(){
  if(!state||signal?.aborted||!root.isConnected)return;
  const pending=pendingCoaching.has(owner)||analysisPending(state.job);
  const {review,consent}=state;
  const hint=consent?.enabled===false?'Manage AI data sharing in Account.':review?.evidence?.trainingPlan
   ?'Confirm finished sessions in Workouts to keep your brief current.':'Save workouts and run check-ins to help personalise your brief.';
  root.innerHTML=`<div class="ai-header"><h2>${title}</h2><span class="ai-status">${review?.model?(review.attempt?.gateway?'Ergo coach':'OpenRouter coach'):'Training log'}</span></div>
  ${coachingContent(review)+coachingContext(review,state.coachingSettings)}
  ${state.previous?`<details class="ai-evidence"><summary>Previous analysis · ${esc(new Date(state.previous.generatedAt).toLocaleDateString('en-AU'))}</summary>${coachingContent(state.previous)}</details>`:''}
  <div class="ai-actions"><p class="ai-feedback-hint">${hint}</p><button class="primary-button" data-ai="generate" type="button">${pending?'Updating analysis…':'Update analysis'}</button><a class="text-button" href="/account#ai-settings">AI data sharing</a></div>
  <p class="ai-message" role="status">${esc(message)}</p>
  ${pending?'<div class="ai-brewing"><div class="ai-track" role="progressbar" aria-label="Preparing coaching analysis"></div></div>':''}
  ${!pending?attemptDetails(state.job?.attempts?.at(-1)??state.latestAttempt?.attempt??review?.attempt,
    state.job?.attempts??state.latestAttempt?.attempts??review?.attempts):''}`;
  root.querySelectorAll('[data-ai]').forEach(button=>{
   button.disabled=busy||pending;
   button.addEventListener('click',()=>void act());
  });
 }
 async function follow(job,token){
  const update=next=>{if(active(token)){state={...state,job:next};message=analysisStatusMessage(next,'Coaching brief ready.');render();}};
  update(job);
  let settled=await observeAnalysisRefresh({request:privateJson,url,job,signal,onState:next=>{if(analysisPending(next))update(next);}});
  if(!active(token))return;
  if(!settled||settled.state==='ready'||settled.state==='cancelled'){
   const next=await privateJson(url).catch(()=>null);
   if(next&&active(token))state=next;
   if(settled?.state==='ready'&&(!next?.review?.model||settled.evidenceHash!==next.review.report?.evidenceHash))
    settled={...settled,state:next?'cancelled':'recorded'};
  }
  update(settled);
 }
 async function load(){
  const token=++request,next=await privateJson(url);
  if(!active(token))return;
  state=next;
  message=next.job?.evidenceHash===next.review?.report?.evidenceHash?analysisStatusMessage(next.job,'Coaching brief ready.'):'';
  render();
  if(analysisPending(next.job))void follow(next.job,token);
 }
 async function act(){
  if(busy||pendingCoaching.has(owner))return;
  pendingCoaching.add(owner);
  const token=++request;busy=true;message='Preparing your update…';render();
  try{
   const next=state.asyncRefresh&&state.ticket&&(state.ticketExpiresAt??Infinity)>Date.now()?
    state:await privateJson(url,{method:'POST',keepalive:true});
   if(token!==request)return;
   state=next;
   if(!next.canEnhance){
    message=next.blocked||'Your coaching brief is up to date.';
    return;
   }
   render();
   const addition=await requestAnalysisEnrichment(privateJson,url,next.review,true,next.ticket);
   if(!active(token))return;
   if(addition?.job)await follow(addition.job,token);
   else if(addition?.report&&addition.evidenceHash===next.review.report.evidenceHash){
    state={...state,review:{...state.review,...addition}};
    message='Coaching brief ready.';
   }else{
    state={...state,latestAttempt:addition};
    message=addition?.attempt?.error||'The coaching response was unavailable. Update analysis to try again.';
   }
  }catch(error){if(active(token))message=error.status===400?'Your recorded brief is ready. Tap Update analysis to try again.':
    'AI couldn’t finish. Your analysis is still available.';if(error.status===400&&active(token))state={...state,ticket:null};}
  finally{
   busy=false;
   pendingCoaching.delete(owner);
   if(owner)dispatchEvent(new CustomEvent('mfa-coaching-settled',{detail:{owner,source:root}}));
   render();
  }
 }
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
