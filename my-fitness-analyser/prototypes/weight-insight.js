import { insightText } from './insight-format.js';
import { AI_SHARING_CHANGED, analysisPending, analysisStatusMessage, observeAnalysisRefresh, requestAnalysisEnrichment } from './analysis-consent.js';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pendingOwners=new Set();
const number=new Intl.NumberFormat('en-AU',{maximumFractionDigits:2});
const formatFact=f=>number.format(f.value)+' '+f.unit;
const shortMoveCount=new Set(['journal.againstTrend','journal.shortMoves']);
export function weightInsightMarkup(data){return data.cloud?'<section id="weight-insight" class="wi-panel" aria-label="Your weight insight"><p role="status">Opening your weight insight…</p></section>':'';}
export function mountWeightInsight({node,data,request,signal}){
 if(!node)return;
 const owner=data.viewer.id,url='/api/private?route=weight-ai';let state,message='',version=0;
 const factText=(id,review)=>{const f=review.evidence.facts.find(f=>f.id===id);return f?formatFact(f):'—';};
 const prose=(text,review)=>esc(insightText(text,review.evidence.facts,f=>shortMoveCount.has(f.id)?number.format(f.value):formatFact(f)));
 function render(){if(!node.isConnected||!state)return;
 const pending=pendingOwners.has(owner)||analysisPending(state.job),review=state.review,insight=review?.insight;
 const factIds=insight?.factIds??review?.report.factIds??[];
 const evidenceMarkup=ids=>`<div class="wi-evidence">${ids.map(id=>`<div><strong>${esc(factText(id,review))}</strong><span>${esc(review.evidence.facts.find(f=>f.id===id)?.label)}</span></div>`).join('')}</div>`;
 const supportingFacts=insight?.textFactIds?factIds.filter(id=>!insight.textFactIds.includes(id)).slice(0,2):[];
 node.innerHTML=`<div class="wi-heading"><h2>Your weight insight</h2><span>${review?.model?'AI insight':'Weight record'}</span></div>
 ${review?`<h3>${prose(insight?.headline??review.report.headline,review)}</h3>
 <p class="wi-explanation">${prose(insight?.interpretation??review.report.explanation,review)}</p>
 ${supportingFacts.length?evidenceMarkup(supportingFacts):''}
 ${insight?.lesson?`<div class="wi-note"><h4>${prose(insight.lessonTitle,review)}</h4><p>${prose(insight.lesson,review)}</p></div>`:
 insight?'':`<p class="wi-next">${prose(review.report.advice,review)}</p>`}
 <details class="wi-method"><summary>See the numbers${insight?.source?' and source':''}</summary>${evidenceMarkup(factIds)}
 ${insight?.source?`<p><a href="${esc(insight.source.url)}" rel="noreferrer">${esc(insight.source.title)}</a></p>`:''}
 <p>Updated ${new Date(review.generatedAt).toLocaleDateString('en-AU')}</p></details>`:''}
 ${state.previous?.insight?`<details class="wi-method"><summary>Previous analysis · ${esc(new Date(state.previous.generatedAt).toLocaleDateString('en-AU'))}</summary>
 <p><strong>${prose(state.previous.insight.headline,state.previous)}</strong></p><p>${prose(state.previous.insight.interpretation,state.previous)}</p></details>`:''}
 <div class="wi-actions"><button type="button" id="generate-weight-insight" class="primary-button" ${pending?'disabled':''}>${pending?'Updating insight…':'Update my insight'}</button>
 <a class="text-button" href="/account#ai-settings">AI data sharing</a></div>
 <p class="wi-status" role="status">${esc(message)}</p>`;
 node.querySelector('#generate-weight-insight')?.addEventListener('click',generate);}
 const active=token=>token===version&&node.isConnected&&!signal?.aborted;
 async function follow(job,token){
  const update=next=>{if(active(token)){state={...state,job:next};message=analysisStatusMessage(next,'Your weight insight is ready.');render();}};
  update(job);
  let settled=await observeAnalysisRefresh({request,url,job,signal,onState:next=>{if(analysisPending(next))update(next);}});
  if(!active(token))return;
  if(!settled||settled.state==='ready'||settled.state==='cancelled'){
   const next=await request(url).catch(()=>null);
   if(next&&active(token))state=next;
   if(settled?.state==='ready'&&(!next?.review?.model||settled.evidenceHash!==next.review.report?.evidenceHash))
    settled={...settled,state:next?'cancelled':'recorded'};
  }
  update(settled);
 }
 async function load(){const token=++version;try{const next=await request(url);if(active(token)){
  state=next;message=next.job?.evidenceHash===next.review?.report?.evidenceHash?analysisStatusMessage(next.job,'Your weight insight is ready.'):'';
  render();if(analysisPending(next.job))void follow(next.job,token);
 }}catch(e){if(active(token)){
  if(state){message='Couldn’t check for an update. Your weight insight is still available.';render();return;}
  node.innerHTML=`<h2>Your weight insight</h2><p role="alert">${esc(e.message)}</p><button type="button" id="retry-weight-ai" class="text-button">Try again</button>`;node.querySelector('#retry-weight-ai')?.addEventListener('click',load);}}}
 async function generate(){if(pendingOwners.has(owner))return;const token=++version;pendingOwners.add(owner);message='';render();try{
 const next=state.asyncRefresh&&state.ticket&&(state.ticketExpiresAt??Infinity)>Date.now()?
  state:await request(url,{method:'POST',keepalive:true});
 const {canEnhance,blocked,...legacyReview}=next;
 const review=next.review??legacyReview;
 if(token!==version)return;
 state=next.asyncRefresh?next:{...state,review};render();
 if(!canEnhance){message=blocked||'Your weight insight is up to date.';return;}
 const addition=await requestAnalysisEnrichment(request,url,review,true,next.ticket);
 if(token!==version||!node.isConnected)return;
 if(addition?.job)await follow(addition.job,token);
 else if(addition?.insight){
  state={...state,review:{...state.review,...addition}};
  message='Your weight insight is ready.';
 }else message=addition?.attempt?.error||'The AI update could not complete. Your weight insight is still available.';
 }catch(e){if(active(token)){message='AI couldn’t finish. Your weight insight is still available.';
  if(e.status===400)state={...state,ticket:null};}}finally{pendingOwners.delete(owner);render();dispatchEvent(new CustomEvent('mfa-weight-ai-settled',{detail:{owner,source:node}}));}}
 addEventListener('storage',e=>{if(e.key===AI_SHARING_CHANGED)void load();},{signal});
 addEventListener('mfa-weight-ai-settled',e=>{if(e.detail.owner===owner&&e.detail.source!==node)void load();},{signal});
 void load();
 return load;
}
