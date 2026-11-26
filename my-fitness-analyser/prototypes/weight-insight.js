import { insightText } from './insight-format.js';
import { OPENROUTER_DISCLOSURE, requestAnalysisEnrichment } from './analysis-consent.js';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pendingOwners=new Set();
function worthKnowingMarkup(note){
 return note?`<div class="wi-note"><h4>Worth knowing</h4><p>${esc(note)}</p></div>`:'';
}
export function weightInsightMarkup(data){return data.cloud?'<section id="weight-insight" class="wi-panel" aria-label="Your weight insight"><p role="status">Opening your weight insight…</p></section>':'';}
export function mountWeightInsight({data,request}){
 const node=document.querySelector('#weight-insight');if(!node)return;
 const owner=data.viewer.id,url='/api/private?route=weight-ai';let state,message='',working=false,version=0;
 const factText=(id,review)=>{const f=review.evidence.facts.find(f=>f.id===id);return f?new Intl.NumberFormat('en-AU',{maximumFractionDigits:2}).format(f.value)+' '+f.unit:'—';};
 const prose=(text,review)=>esc(insightText(text,review.evidence.facts,f=>new Intl.NumberFormat('en-AU',{maximumFractionDigits:2}).format(f.value)+' '+f.unit));
 function render(){if(!node.isConnected||!state)return;
 const pending=pendingOwners.has(owner),consent=state.consent?.enabled,review=state.review,extra=review?.enrichment;
 node.innerHTML=`<div class="wi-heading"><h2>Your weight insight</h2><span>Weight record</span></div>
 ${review?`<h3>${prose(review.report.headline,review)}</h3><p class="wi-explanation">${prose(review.report.explanation,review)}</p><p class="wi-next">${prose(review.report.advice,review)}</p>
 ${extra?`<p class="wi-explanation">${prose(extra.explanation,review)}</p><p class="wi-next">${prose(extra.nextCheck,review)}</p>${worthKnowingMarkup(extra.worthKnowing)}`:''}
 <details class="wi-method"><summary>See the numbers</summary><div class="wi-evidence">${[...new Set([...review.report.factIds,...(extra?.factIds??[])])].map(id=>`<div><strong>${esc(factText(id,review))}</strong><span>${esc(review.evidence.facts.find(f=>f.id===id)?.label)}</span></div>`).join('')}</div>
 <p>Updated ${new Date(review.generatedAt).toLocaleDateString('en-AU')}${review.model?' · OpenRouter selection':''}</p></details>`:''}
 <div class="wi-actions"><button type="button" id="generate-weight-insight" class="primary-button" ${pending||working?'disabled':''}>${pending?'Updating insight…':'Update my insight'}</button></div>
 <p class="wi-status" role="status">${esc(message)}</p>
 <details class="wi-sharing"><summary>AI settings</summary><p>Optional finding selection shares a limited summary of weight changes and trends with OpenRouter and its model provider. Names and notes stay private.</p><p>Turning sharing off stops future calls. Your recorded insight is still available.</p><button type="button" class="text-button" id="toggle-weight-ai" ${working?'disabled':''}>${consent===true?'Turn weight sharing off':'Allow OpenRouter sharing'}</button></details>`;
 node.querySelector('#generate-weight-insight')?.addEventListener('click',generate);
 node.querySelector('#toggle-weight-ai')?.addEventListener('click',()=>preference(consent!==true));}
 async function load(){const token=++version;try{const next=await request(url);if(token===version){state=next;render();}}catch(e){if(node.isConnected&&token===version){node.innerHTML=`<h2>Your weight insight</h2><p role="alert">${esc(e.message)}</p><button type="button" id="retry-weight-ai" class="text-button">Try again</button>`;node.querySelector('#retry-weight-ai')?.addEventListener('click',load);}}}
 async function preference(enabled){if(working)return;++version;working=true;message='';render();try{
 await request('/api/private?route=weight-ai-consent',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled,disclosureVersion:OPENROUTER_DISCLOSURE.weight})});
 try{localStorage.setItem('mfa-weight-ai-changed',String(Date.now()));}catch{}await load();
 }catch(e){message=e.message;}finally{working=false;render();}}
 async function generate(){if(pendingOwners.has(owner))return;const token=++version;pendingOwners.add(owner);message='';render();try{
 const {canEnhance,...review}=await request(url,{method:'POST'});
 if(token!==version||!node.isConnected)return;
 state={...state,review};message='Your weight insight is up to date.';
 void requestAnalysisEnrichment(request,url,review,canEnhance).then(addition=>{
  if(addition&&token===version&&node.isConnected){state={...state,review:{...state.review,...addition}};render();}
 });
 }catch(e){if(token===version)message=e.message;}finally{pendingOwners.delete(owner);render();dispatchEvent(new CustomEvent('mfa-weight-ai-settled',{detail:{owner,source:node}}));}}
 const refresh=e=>{if(e.key==='mfa-weight-ai-changed'){if(node.isConnected)void load();else removeEventListener('storage',refresh);}};addEventListener('storage',refresh);
 const settled=e=>{if(!node.isConnected){removeEventListener('mfa-weight-ai-settled',settled);return;}if(e.detail.owner===owner&&e.detail.source!==node)void load();};addEventListener('mfa-weight-ai-settled',settled);void load();
}
