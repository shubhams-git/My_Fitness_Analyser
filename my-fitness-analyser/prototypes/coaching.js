import { coachingContent, esc } from './coaching-content.js';
import { privateJson } from './session.js';
import { OPENROUTER_DISCLOSURE } from './analysis-consent.js';
export { coachingContent, formatFact } from './coaching-content.js';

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

const choices=(name,label,options,value)=>`<fieldset><legend>${label}</legend><div class="ai-chips">${options.map(([id,text])=>
 `<label><input type="radio" required name="${name}" value="${id}" ${value===id?'checked':''}> ${text}</label>`).join('')}</div></fieldset>`;
function coachingInputs(settings){
 const {event,checkin,hrSource}=settings??{};
 return `${checkin?`<form data-coaching-input="checkin" class="ai-next">
 <h4>How did your latest run feel?</h4>
 ${choices('breathing','Talk test',[['sentences','Full sentences'],['phrases','Short phrases'],['few-words','A few words']],checkin.answers.breathing)}
 ${choices('finish','Finish',[['plenty','Plenty left'],['right','About right'],['limit','At my limit']],checkin.answers.finish)}
 ${choices('discomfort','Discomfort',[['none','None'],['mild','Mild'],['affected','Affected my run']],checkin.answers.discomfort)}
 <label>Effort from 1 to 10 <input name="effort" type="number" min="1" max="10" value="${esc(checkin.answers.effort)}" required></label>
 <label>Discomfort location <select name="location"><option value="">Choose if you felt discomfort</option>
 ${['shin','knee','ankle','foot','hip','other'].map(site=>`<option value="${site}" ${site===checkin.location?'selected':''}>${site}</option>`).join('')}</select></label>
 <button class="secondary-button" type="submit">Save check-in and update analysis</button></form>`:''}
 <details class="ai-evidence"><summary>Upcoming event</summary>
 <form data-coaching-input="event"><label>Event name <input name="name" maxlength="80" value="${esc(event?.name)}"></label><label>Event date <input name="date" type="date" required value="${esc(event?.date)}"></label>
 <label>Distance (km) <input name="distance" type="number" min="0.1" max="500" step="0.001" required value="${event?event.distanceM/1000:''}"></label>
 <button class="secondary-button" type="submit">Save event</button>
 ${event?'<button type="button" class="text-button" data-ai="clear-event">Remove event</button>':''}</form></details>
 <details class="ai-evidence"><summary>Heart-rate source</summary>
 <form data-coaching-input="hr-source"><label>Usual sensor for your recent runs <select name="source">
 <option value="">Unknown</option>${[['wrist','Wrist'],['chest strap','Chest strap'],['mixed','Mixed']].map(([value,label])=>
  `<option value="${value}" ${hrSource===value?'selected':''}>${label}</option>`).join('')}</select></label>
 <button class="secondary-button" type="submit">Save heart-rate source</button></form></details>`;
}
export async function mountCoaching(root,{settings=false,signal}={}){
 root.classList.add('ai-space');root.id=settings?'ai-settings':'coaching';
 const heading=settings?'h3':'h2',title=settings?'Training analysis':'Your coaching brief';
 root.innerHTML='<'+heading+'>'+title+'</'+heading+'><p role="status">Reading your training…</p>';
 const url='/api/private?route=ai-review';
 let state,busy=false,message='',request=0,lapTimer,lap=0,started=0,inputDraft;
 const active=token=>token===request&&!signal?.aborted&&root.isConnected;
 function render(){
  if(!state||signal?.aborted||!root.isConnected)return;
  const {review,consent}=state,enabled=consent?.enabled===true;
  root.innerHTML=`<div class="ai-header"><${heading}>${title}</${heading}><span class="ai-status">${settings?(enabled?'Sharing on':'Sharing off'):review?.model?'OpenRouter coach':'Run record'}</span></div>
  ${settings?`<details class="ai-sharing" open><summary>What is shared with OpenRouter?</summary>
    <p>Training coaching shares summaries of recent runs and splits, structured check-ins, training volume, workout summaries, active goals and zones, and available recovery measurements with OpenRouter and the model providers used for the brief. Names, GPS routes and notes stay private.</p>
    <p>Turning sharing off stops future requests. Your coaching brief is still available.</p></details>
    <button class="secondary-button" data-ai="sharing" type="button">${enabled?'Turn AI sharing off':'Allow OpenRouter sharing'}</button>`:coachingContent(review)+coachingInputs(state.coachingSettings)+`<div class="ai-actions"><button class="primary-button" data-ai="generate" type="button">${busy?'Updating analysis…':'Update analysis'}</button><a class="text-button" href="/account#ai-settings">AI settings</a></div>`}
  <p class="ai-message" role="status">${esc(message)}</p>
  ${busy&&!settings?`<div class="ai-brewing"><div class="ai-track" role="progressbar" aria-label="Preparing coaching analysis"></div>
   <p data-ai-lap>${trackCalls[lap]}</p><span class="ai-elapsed" data-ai-elapsed aria-hidden="true">0 s</span></div>`:''}
  ${!settings&&!busy?attemptDetails(review?.attempt,review?.attempts):''}`;
  root.querySelectorAll('[data-coaching-kind]').forEach(select=>{
   select.disabled=busy;
   select.onchange=()=>{if(select.value)void act('generate',{action:'kind',id:select.dataset.coachingKind,kind:select.value==='auto'?null:select.value});};
  });
  root.querySelectorAll('[data-coaching-input]').forEach(form=>{
   if(inputDraft?.type===form.dataset.coachingInput){
    form.closest('details')?.setAttribute('open','');
    for(const [name,value] of Object.entries(inputDraft.fields))if(form.elements.namedItem(name))form.elements.namedItem(name).value=value;
   }
   if(form.dataset.coachingInput==='checkin'){
    const location=form.elements.namedItem('location');
    const setLocationRequired=()=>{const value=form.elements.namedItem('discomfort').value;location.required=Boolean(value&&value!=='none');};
    form.addEventListener('change',setLocationRequired);
    setLocationRequired();
   }
   for(const element of form.elements)element.disabled=busy;
   form.onsubmit=event=>{
    event.preventDefault();
    if(busy)return;
    const fields=Object.fromEntries(new FormData(form)),{checkin}=state.coachingSettings??{};
    inputDraft={type:form.dataset.coachingInput,fields};
    const data=form.dataset.coachingInput==='hr-source'?{action:'hr-source',source:fields.source||null}:
     form.dataset.coachingInput==='event'?{action:'event',event:{name:fields.name,date:fields.date,distanceM:Math.round(Number(fields.distance)*1000)}}:
     {action:'checkin',id:checkin.id,revision:checkin.revision,answers:fields,location:fields.location};
    void act('generate',data);
   };
  });
  root.querySelectorAll('[data-ai]').forEach(button=>{button.disabled=busy;button.addEventListener('click',()=>void (button.dataset.ai==='clear-event'?act('generate',{action:'event',event:null}):act(button.dataset.ai)));});
 }
 async function load(){const token=++request,next=await privateJson(url+(settings?'&view=settings':''));if(active(token)){state=next;render();}}
 async function act(action,input){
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
    if(input){
     await privateJson('/api/private?route=coaching-input',{method:'POST',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
     inputDraft=undefined;
    }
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
     message=addition.fallback?'Showing your recorded coaching brief. '+(addition.attempt?.error??''):'Coaching brief ready.';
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
