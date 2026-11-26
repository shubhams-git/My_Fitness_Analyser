import { insightText,reportHasSupportedLimits } from './insight-format.js';
import { privateJson } from './session.js';
import { OPENROUTER_DISCLOSURE } from './analysis-consent.js';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function formatFact(f){const v=f?.value;if(!Number.isFinite(v))return 'Unavailable';if(f.unit==='zone')return 'Zone '+Math.round(v);if(f.unit==='%')return new Intl.NumberFormat('en-AU',{maximumFractionDigits:1}).format(v)+'%';if(f.unit==='s/km'){const n=Math.round(Math.abs(v));return (v<0?'−':'')+Math.floor(n/60)+':'+String(n%60).padStart(2,'0')+' /km';}if(f.unit==='m')return new Intl.NumberFormat('en-AU',{maximumFractionDigits:2}).format(v/1000)+' km';if(f.unit==='s'){const n=Math.round(v);return Math.floor(n/60)+':'+String(n%60).padStart(2,'0');}return new Intl.NumberFormat('en-AU',{maximumFractionDigits:1}).format(v)+(f.unit==='count'?'':f.unit==='bpm'?' bpm':f.unit==='spm'?' spm':f.unit==='/10'?' /10':' '+f.unit);}
const chartLabels={pace:'Pace comparison',distance:'Distance comparison',heart_rate:'Heart-rate comparison'};
const chartFacts={pace:'paceSPerKm',distance:'distanceM',heart_rate:'hrBpm'};

export function coachingContent(review){
 if(!review||review.stale||!reportHasSupportedLimits(review.report,review.evidence.facts))return '';
 const {verdict,findings,charts,worthKnowing}=review.report;
 const enrichment=review.enrichment;
 const facts=new Map(review.evidence.facts.map(f=>[f.id,f]));
 const prose=text=>esc(insightText(text,review.evidence.facts,formatFact));
 const proof=(ids,heading)=>{
  const measurements=ids.map(id=>facts.get(id)).filter(Boolean);
  const refs=[...new Set(measurements.flatMap(f=>f.sessionIds||[]))].filter(ref=>review.mapping[ref]);
  return `<details class="ai-evidence"><summary aria-label="Supporting evidence for ${prose(heading)}">Supporting evidence</summary>
   <dl class="ai-proof">${measurements.map(f=>`<div><dt>${esc(f.label)}</dt><dd>${esc(formatFact(f))}</dd></div>`).join('')}</dl>
   ${refs.length?`<div class="ai-source-links">${refs.map((ref,i)=>`<a href="/app.html?activity=${encodeURIComponent(review.mapping[ref])}">View cited run ${i+1}</a>`).join('')}</div>`:''}
  </details>`;
 };
 const comparison=chart=>`<details class="ai-evidence ai-comparison"><summary>${chartLabels[chart.type]}</summary>
  <table><caption class="sr-only">Recorded values for the cited runs</caption>
  <thead><tr><th scope="col">Run</th><th scope="col">Value</th></tr></thead>
  <tbody>${chart.sessionIds.map((ref,i)=>{
   const value=formatFact(facts.get(ref+'.'+chartFacts[chart.type]));
   const distance=facts.get(ref+'.distanceM');
   const label=`Run ${i+1}${distance&&chart.type!=='distance'?' · '+formatFact(distance):''}`;
   return `<tr><th scope="row">${review.mapping[ref]?`<a href="/app.html?activity=${encodeURIComponent(review.mapping[ref])}">${esc(label)}</a>`:esc(label)}</th><td>${esc(value)}</td></tr>`;
  }).join('')}</tbody></table></details>`;
 return `<div class="ai-verdict">
   <h3 tabindex="-1">${prose(verdict.text)}</h3><p class="ai-explanation">${prose(verdict.explanation)}</p>
  </div>
  <div class="ai-next">
   <h4><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 17 17 5M7 5h10v10"/></svg>For your next run</h4>
   <p>${prose(verdict.nextAction)}</p>
  </div>
  ${worthKnowing?`<div class="ai-knowledge"><h4>Worth knowing</h4><p>${esc(worthKnowing)}</p></div>`:''}
  ${proof(verdict.factIds,verdict.text)}
  ${findings.length?`<details class="ai-analysis ai-evidence"${review.model?' open':''}>
   <summary>Training findings</summary>
   ${findings.map(f=>`<article><h4>${prose(f.headline)}</h4>
    <p>${prose(f.explanation)}</p><p class="ai-action-line">${prose(f.nextAction)}</p>
    ${proof(f.factIds,f.headline)}</article>`).join('')}
  </details>`:''}
  ${charts.map(comparison).join('')}
  ${enrichment?`<div class="ai-knowledge"><h4>Additional context</h4><p>${prose(enrichment.explanation)}</p><p>${prose(enrichment.nextCheck)}</p>${proof(enrichment.factIds,'Additional context')}<p>${esc(enrichment.worthKnowing)}</p></div>`:''}
  <p class="ai-fine ai-credit">Updated ${esc(new Date(review.generatedAt).toLocaleDateString('en-AU',{day:'numeric',month:'short',year:'numeric'}))} · ${review.model?'OpenRouter coaching':'Run record'}</p>`;
}


const trackCalls = ['Lacing up the run log…', 'Checking the splits against your recent runs…',
 'Following the effort through the finish…', 'Looking for the cue that matters next…'];
const tokenCount = value => Number.isSafeInteger(value) ? value.toLocaleString('en-AU') : 'Unavailable';

function attemptDetails(attempt, attempts){
 if(!attempt?.model)return '';
 const rows=[
  ['Model',attempt.model],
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
    `<li>${esc(entry.model)} · ${esc(entry.error || 'Valid brief')}</li>`).join('')}</ol>`:''}</details>`;
}

export async function mountCoaching(root,{settings=false,signal}={}){
 root.classList.add('ai-space');root.id=settings?'ai-settings':'coaching';
 const heading=settings?'h3':'h2',title=settings?'Training analysis':'Your coaching brief';
 root.innerHTML='<'+heading+'>'+title+'</'+heading+'><p role="status">Reading your training…</p>';
 const url='/api/private?route=ai-review';
 let state,busy=false,message='',request=0,lapTimer,lap=0,started=0;
 const active=token=>token===request&&!signal?.aborted&&root.isConnected;
 function render(){
  if(!state||signal?.aborted||!root.isConnected)return;
  const {review,consent}=state,enabled=consent?.enabled===true;
  root.innerHTML=`<div class="ai-header"><${heading}>${title}</${heading}><span class="ai-status">${settings?(enabled?'Sharing on':'Sharing off'):review?.model?'OpenRouter coach':'Run record'}</span></div>
  ${settings?`<details class="ai-sharing" open><summary>What is shared with OpenRouter?</summary>
    <p>Training coaching shares summaries of recent runs and splits, structured check-ins, training volume, workout summaries, active goals and zones, and available recovery measurements with OpenRouter and the model providers used for the brief. Names, GPS routes and notes stay private.</p>
    <p>Turning sharing off stops future requests. Your coaching brief is still available.</p></details>
    <button class="secondary-button" data-ai="sharing" type="button">${enabled?'Turn AI sharing off':'Allow OpenRouter sharing'}</button>`:coachingContent(review)+`<div class="ai-actions"><button class="primary-button" data-ai="generate" type="button">${busy?'Updating analysis…':'Update analysis'}</button><a class="text-button" href="/account#ai-settings">AI settings</a></div>`}
  <p class="ai-message" role="status">${esc(message)}</p>
  ${busy&&!settings?`<div class="ai-brewing"><div class="ai-track" role="progressbar" aria-label="Preparing coaching analysis"></div>
   <p data-ai-lap>${trackCalls[lap]}</p><span class="ai-elapsed" data-ai-elapsed aria-hidden="true">0 s</span></div>`:''}
  ${!settings&&!busy?attemptDetails(review?.attempt,review?.attempts):''}`;
  root.querySelectorAll('[data-ai]').forEach(button=>{button.disabled=busy;button.addEventListener('click',()=>void act(button.dataset.ai));});
 }
 async function load(){const token=++request,next=await privateJson(url+(settings?'&view=settings':''));if(active(token)){state=next;render();}}
 async function act(action){
  if(busy)return;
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
   if(action==='sharing'){
    const consent=await privateJson('/api/private?route=ai-consent',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({enabled:state.consent.enabled!==true,disclosureVersion:OPENROUTER_DISCLOSURE.training})});
    if(active(token)){state={...state,consent};message='Sharing preference saved.';try{localStorage.setItem('mfa-ai-preference-changed',String(Date.now()));}catch{}}
   }else{
    const next=await privateJson(url,{method:'POST'});
    if(!active(token))return;
    state=next;
    if(!next.canEnhance){
     message=next.blocked||'Your coaching brief is up to date.';
     return;
    }
    render();
    const addition=await privateJson(url+'&enrich=1',{method:'POST',signal,headers:{'Content-Type':'application/json'},
     body:JSON.stringify({evidenceHash:next.review.report.evidenceHash})});
    if(!active(token))return;
    if(addition?.report&&addition.evidenceHash===next.review.report.evidenceHash){
     state={...state,review:{...state.review,...addition}};
     message='Coaching brief ready.';
    }else{
     state={...state,review:{...state.review,attempt:addition?.attempt,attempts:addition?.attempts}};
     message=addition?.attempt?.error||'The coaching response was unavailable. Update analysis to try again.';
    }
   }
  }catch(error){if(active(token))message=error.message;}
  finally{clearInterval(lapTimer);busy=false;render();}
 }
 signal?.addEventListener('abort',()=>clearInterval(lapTimer),{once:true});
 addEventListener('storage',event=>{if(event.key==='mfa-ai-preference-changed')void load().catch(()=>{});},{signal});
 try{await load();}catch(error){if(!signal?.aborted&&root.isConnected)root.innerHTML='<'+heading+'>'+title+'</'+heading+'><p role="status">'+esc(error.message)+'</p>';}
}
