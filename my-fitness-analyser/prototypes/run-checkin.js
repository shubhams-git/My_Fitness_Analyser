import {activityKind,garminTrainingKind,RUN_INTENTS} from './activity-kind.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const emptyDraft = () => ({answers:{effort:null,breathing:null,discomfort:null,finish:null},location:null,intent:null,note:'',context:[],complete:false,pending:false});
const options={effort:Array.from({length:10},(_,i)=>[String(i+1),String(i+1)]),breathing:[['sentences','Sentences'],['phrases','Phrases'],['few-words','Few words']],discomfort:[['none','None'],['mild','Mild'],['affected','Affected the run']],finish:[['plenty','Plenty left'],['right','About right'],['limit','Near limit']]};

export function checkinFields(draft,activity,icon){
  const count=Object.values(draft.answers).filter(x=>x!==null).length;
  function question(name,title,description,number){return `<fieldset class="question" data-question="${name}"><legend><span class="question-number">${number}</span>${title}</legend>${description?`<p class="question-helper">${description}</p>`:''}<div class="choice-grid ${name==='effort'?'effort-grid':''}">${options[name].map(([value,label])=>`<label class="choice"><input type="radio" name="${name}" value="${value}" ${String(draft.answers[name])===value?'checked':''}><span>${name==='discomfort'&&value==='affected'&&activity.sport==='Walk'?'Affected the walk':label}</span></label>`).join('')}</div>${name==='effort'?'<div class="scale-labels"><span>Very easy</span><span>Maximum</span></div>':''}<p class="question-error" id="error-${name}"></p></fieldset>`;}
  function runIntentField(){
    const kind=garminTrainingKind(activity)??activityKind(activity);
    if(!['run','treadmill'].includes(kind))return '';
    return `<label class="checkin-intent" for="run-intent"><span>Run intent <small>Optional</small></span>
      <select id="run-intent" name="intent"><option value="">Intent not set</option>
      ${Object.entries(RUN_INTENTS).map(([id,label])=>`<option value="${id}"${draft.intent===id?' selected':''}>${label}</option>`).join('')}</select></label>`;
  }
  return `<div class="checkin-intro"><div><h2>How did this ${activity.sport==='Walk'?'walk':'run'} feel?</h2></div><span class="form-count">${count} of 4</span></div><p class="checkin-helper">Four quick answers. No right or wrong.</p><div class="form-progress" aria-hidden="true">${Object.values(draft.answers).map(x=>`<i class="${x!==null?'answered':''}"></i>`).join('')}</div>${question('effort','Whole-session effort','How hard did the session feel overall?',1)}${question('breathing','Could you hold a conversation?','',2)}${question('discomfort','Any discomfort?','',3)}<fieldset class="location-question question" data-question="location" ${!draft.answers.discomfort||draft.answers.discomfort==='none'?'hidden':''}><legend>Where did you feel it?</legend><div class="choice-grid location-grid">${['Shin','Knee','Ankle','Foot','Hip','Other'].map(label=>`<label class="choice"><input type="radio" name="location" value="${label.toLowerCase()}" ${draft.location===label.toLowerCase()?'checked':''}><span>${label}</span></label>`).join('')}</div><p class="question-error" id="error-location"></p></fieldset>${question('finish','How did you finish?','',4)}${runIntentField()}<details class="optional-context" ${draft.note||draft.context.length?'open':''}><summary>Add context or a note <span>Optional</span>${icon('plus')}</summary><div class="context-chips">${['Heat','Poor sleep','Busy day','New shoes'].map(label=>`<button type="button" data-context="${label}" aria-pressed="${draft.context.includes(label)}">${label}</button>`).join('')}</div><label class="note-label">Anything else?<textarea name="note" maxlength="500" rows="3" placeholder="A detail you want to remember…">${escape(draft.note)}</textarea></label></details>`;
}

export function changeCheckin(container,draft,input){
  if(input.name==='intent'){draft.intent=input.value||null;return;}
  if(input.name==='note'){draft.note=input.value;return;}
  if(input.name==='location')draft.location=input.value;
  else draft.answers[input.name]=input.value;
  if(input.name==='discomfort'&&input.value==='none'){
    draft.location=null;
    container.querySelectorAll('input[name="location"]').forEach(x=>x.checked=false);
  }
  const group=input.closest('.question');
  if(group){
    group.classList.remove('missing');
    group.querySelector('.question-error').textContent='';
    group.querySelectorAll('input').forEach(field=>{
      field.removeAttribute('aria-invalid');field.removeAttribute('aria-describedby');
    });
  }
  container.querySelector('.location-question').hidden=!draft.answers.discomfort||draft.answers.discomfort==='none';
  const values=Object.values(draft.answers);
  container.querySelector('.form-count').textContent=values.filter(x=>x!==null).length+' of 4';
  [...container.querySelector('.form-progress').children].forEach((x,i)=>x.classList.toggle('answered',values[i]!==null));
}

export function missingCheckin(draft){
  const missing=Object.keys(options).find(key=>!options[key].some(([value])=>value===String(draft.answers[key])));
  if(missing)return [missing,'Choose an answer for this question.'];
  if(draft.answers.discomfort!=='none'&&!['shin','knee','ankle','foot','hip','other'].includes(draft.location))
    return ['location','Choose where you felt the discomfort.'];
}

export function cleanCheckin(input,effort){
  const checkin=emptyDraft();
  for(const name of Object.keys(options)){
    const value=input?.answers?.[name]??(name==='effort'?effort:null);
    if(options[name].some(([k])=>String(value)===k))checkin.answers[name]=String(value);
  }
  if(['shin','knee','ankle','foot','hip','other'].includes(input?.location)&&checkin.answers.discomfort!=='none')checkin.location=input.location;
  if(Object.hasOwn(RUN_INTENTS,input?.intent))checkin.intent=input.intent;
  if(Array.isArray(input?.context))checkin.context=input.context.filter(x=>['Heat','Poor sleep','Busy day','New shoes'].includes(x));
  if(typeof input?.note==='string')checkin.note=input.note.slice(0,500);
  if(Number.isSafeInteger(input?.revision))checkin.revision=input.revision;
  checkin.complete=input?.complete===true&&!missingCheckin(checkin);
  return checkin;
}

// Prefer explicit instructions on a future schedule. Older Stride exports put
// all three phases in plan prose. Only recognise instructions present there.
export function runRoutine(plan,session,date){
  const explicit=session.runSteps;
  if(Array.isArray(explicit))return explicit.filter(r=>['warmup','march','main','cooldown','stretch'].includes(r?.id)&&
    typeof r.title==='string'&&typeof r.detail==='string');
  const text=Array.isArray(plan.runInstructions)?plan.runInstructions.filter(x=>typeof x==='string').join(' '):'';
  const primary={id:'main',title:'Run / walk',detail:session.description||session.title};
  const applies=text.match(/Applies from (\d{1,2} [a-z]{3,9})\./i);
  if(applies&&plan.meta?.lastReviewed){
    const threshold=Date.parse(applies[1]+' '+plan.meta.lastReviewed.slice(0,4)+' GMT');
    if(Number.isFinite(threshold)&&Date.parse(date)<threshold)return [primary];
  }
  const steps=[];
  const warm=text.match(/Walk easily for (\d+[–-]\d+ min) first/i);
  const cool=text.match(/Cool down with about (\d+ min) walking/i);
  const intervals=text.match(/Alternate [^.]*?jogging [^.]*?walking[^.]*\./i);
  if(warm)steps.push({id:'warmup',title:'Warm-up · '+warm[1],detail:'Walk at an easy effort.'});
  const march=text.match(/On Tuesday replace part of the walk with [^.]*marching[^.]*\.(?: Alternate arm and knee[^.]*\.)?(?: No skipping[^.]*\.)?/i);
  if(march&&new Date(date+'T12:00:00Z').getUTCDay()===2){
    steps.push({id:'march',title:'Optional marches',detail:march[0].replace('On Tuesday replace','Replace')});
    primary.detail=primary.detail.replace('Try two easy 15 m marching passes during warm-up. ','');
  }
  if(intervals)primary.detail+=' '+intervals[0];
  steps.push(primary);
  if(cool)steps.push({id:'cooldown',title:'Cool-down · about '+cool[1],detail:'Walk to finish.'});
  return steps;
}

// Training's activity ID is the only durable link. Same-day matches are
// candidates for the member to choose, never proof of plan adherence.
export function runCandidates(activities,date,logs,sessionId){
  const used=new Set(Object.entries(logs).filter(([id])=>id!==sessionId).map(([,log])=>log.activityId));
  return activities.filter(a=>a.date===date&&a.sourceKind!=='screenshot'&&(a.run||a.kind==='treadmill')&&!used.has(a.id));
}
