import {privateJson} from './session.js';
import {days,readImport,setRows} from './workout-model.js';

const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=(date,options)=>new Date(date+'T12:00:00').toLocaleDateString('en-AU',options);
const short=date=>fmt(date,{day:'numeric',month:'short'});
const dayName=date=>fmt(date,{weekday:'short'});
const today=()=>new Intl.DateTimeFormat('sv-SE').format(new Date());
const workoutTitle=s=>s.title.replace(/^(?:Full body )?[ABC] · /,'').replace(/ · (Intro|Return|Build|Full|Light|Deload)$/,'');
const types={strength:'Strength',run:'Run',rest:'Recovery',cardio:'Cardio',conditioning:'Conditioning'};
const paths={
 strength:'M2 12h20M5 6v12M8 4v16M16 4v16M19 6v12',rest:'M20 14A9 9 0 1 1 10 4a8 8 0 0 0 10 10Z',
 run:'M16 4a1.5 1.5 0 1 1 3 0 1.5 1.5 0 1 1-3 0M5 9l5-3 5 2 2 4h4m-7-4-4 6 5 2 1 5M10 14l-3 5H2',
 cardio:'M1 12h6l3-8 4 16 3-8h6',prev:'m15 6-6 6 6 6',next:'m9 6 6 6-6 6',close:'m6 6 12 12M6 18 18 6',
 tick:'m5 12 4 4L19 6',plan:'M4 5h16v16H4zM8 3v4m8-4v4M4 10h16m-12 5h2m4 0h2',copy:'M8 8h12v13H8zM4 16H3V3h12v1',
 upload:'M12 16V3m-5 5 5-5 5 5M3 15v6h18v-6',down:'m6 9 6 6 6-6'};
const icon=k=>`<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[k]||paths.cardio}"/></svg>`;
const button=(act,text,cls='',label='')=>`<button type="button" data-do="${act}" class="${cls}" ${label?'aria-label="'+esc(label)+'"':''}>${text}</button>`;
const sets=t=>t.exercises.reduce((a,e)=>a+e.sets,0);
const info=(p,s)=>s.type==='strength'?sets(p.templates[s.templateId])+' sets':s.type==='run'?s.distanceKm+' km':s.minutes?s.minutes+' min':'';
const exercises=(p,s)=>p.templates[s.templateId]?.exercises||[];
const viewDate=d=>fmt(d,{weekday:'long',day:'numeric',month:'short'});
function art(kind){
  // A loaded sleeve, seen from the end of the bar. Repeated rims mark each plate.
  const plate=(x,r)=>`<g transform="translate(${x} 88) scale(${r})"><ellipse rx="42" ry="78" fill="url(#wk-rim)"/><ellipse cx="13" rx="42" ry="78" fill="url(#wk-face)" stroke="#ffbd94"/><ellipse cx="14" rx="34" ry="65" stroke="#e89769" stroke-width="2"/><ellipse cx="15" rx="28" ry="54" stroke="#743932"/><ellipse cx="15" rx="13" ry="23" fill="#121a27" stroke="#ffae89"/></g>`;
  return `<svg class="wk-art" aria-hidden="true" viewBox="0 0 245 180" fill="none"><defs>
    <linearGradient id="wk-rim" x2="0" y2="1"><stop stop-color="#ffd9bd"/><stop offset=".32" stop-color="#de673a"/><stop offset=".78" stop-color="#401b1c"/><stop offset="1" stop-color="#e67442"/></linearGradient>
    <linearGradient id="wk-face" x2=".9" y2=".8"><stop stop-color="#ea6e36"/><stop offset=".52" stop-color="#732f26"/><stop offset="1" stop-color="#231b21"/></linearGradient>
    <linearGradient id="wk-bar" x2="0" y2="1"><stop stop-color="#7e91a3"/><stop offset=".23" stop-color="#eff6ff"/><stop offset=".65" stop-color="#2d3c4d"/><stop offset="1" stop-color="#71849c"/></linearGradient></defs>
    ${kind==='strength'?`<g transform="rotate(-24 128 84)"><path d="M-20 80H90v16H-20z" fill="url(#wk-bar)"/>${plate(91,1)}${plate(113,.98)}${plate(136,.92)}<path d="M150 73h87v30h-87q-15-15 0-30" fill="url(#wk-bar)"/><ellipse cx="237" cy="88" rx="8" ry="15" fill="#0d1926" stroke="#c2cfdd"/></g>`:
    Array.from({length:13},(_,i)=>`<path transform="translate(0 ${i*8})" stroke="${kind==='rest'?'#76d6af':'#8ecbff'}" stroke-width="2" d="M0 92C120 63 70 5 166 23S245 4 280 -50"/>`).join('')}
  </svg>`;
}

export function mountWorkouts({root,data,route,signal}){
  let {plan,logs,revision}=data;
  const owner=data.viewer?.id||'local';
  const $=selector=>root.querySelector(selector);
  let date=today(),selected=0,week,entry,session,step,pending,trigger,busy=false;
  const draftKey=id=>'mfa-private:'+owner+':workout:'+id;
  function draft(id){try{return JSON.parse(localStorage.getItem(draftKey(id)));}catch{return null;}}
  function status(s){return draft(s.id)?'Draft':logs[s.id]?.done?'Done':logs[s.id]?'In progress':'';}
  root.innerHTML='<main class="wk"><div id="wk-body"></div><dialog aria-labelledby="wk-title"></dialog><p class="wk-notice" role="status"></p></main>';
  const dialog=$('dialog');
  const notify=text=>{$('.wk-notice').textContent=text;setTimeout(()=>{if($('.wk-notice')?.textContent===text)$('.wk-notice').textContent='';},3700);};
  function chooseDate(key){
    const calendar=days(plan);
    date=calendar.find(d=>d.date>=key)?.date||calendar.at(-1).date;
    week=plan.weeks.findIndex(w=>w.days.some(d=>d.date===date));
    selected=0;
  }
  const current=()=>plan.weeks[week].days.find(d=>d.date===date);
  function render(){
    const heading=`<header class="wk-top"><div><h1>Workouts</h1><p>${plan?esc(plan.meta.name):'Your training plan'}</p></div>${button('manage',icon('plan')+' Plan','wk-outline')}</header>`;
    const container=$('#wk-body');
    if(!plan){
      container.innerHTML=heading+`<section class="wk-hero wk-empty">${art('strength')}<h2>Bring in your week</h2><p>Choose a Stride plan or a backup with your past workouts.</p>${button('manage','Import plan '+icon('upload'),'wk-primary')}</section>`;
      return;
    }
    const w=plan.weeks[week],sessions=current().sessions,s=sessions[selected];
    const active=w.days.flatMap(d=>d.sessions.filter(x=>x.type!=='rest'));
    const done=active.filter(x=>logs[x.id]?.done).length;
    const dayButtons=w.days.map((d,i)=>{
      const work=d.sessions.filter(x=>x.type!=='rest');
      const complete=work.length&&work.every(x=>logs[x.id]?.done);
      return `<button data-do="day:${i}" aria-label="${viewDate(d.date)}, ${d.sessions.map(x=>types[x.type]).join(', ')||'No sessions'}" aria-pressed="${date===d.date}" ${today()===d.date?'aria-current="date"':''}><small>${dayName(d.date)}</small><b>${Number(d.date.slice(-2))}</b><span>${complete?icon('tick'):work.map(x=>'<i class="'+x.type+'"></i>').join('')||'–'}</span></button>`;
    }).join('');
    const list=w.days.map((d,i)=>d.sessions.map((x,j)=>`<button class="wk-row" data-do="pick:${i}:${j}" aria-pressed="${date===d.date&&j===selected}"><span>${dayName(d.date)} ${Number(d.date.slice(-2))}</span>${icon(x.type)}<strong>${esc(x.type==='strength'?workoutTitle(x):types[x.type])}${x.optional?' · Optional':''}</strong><small>${status(x)||info(plan,x)}</small></button>`).join('')).join('');
    container.innerHTML=heading+`<div class="wk-layout"><section class="wk-calendar" aria-label="Schedule">
      <div class="wk-range">${button('prev',icon('prev'),'','Previous week')}<select aria-label="Choose week">${plan.weeks.map((v,i)=>`<option value="${i}" ${week===i?'selected':''}>${short(v.start)} – ${short(v.days[6].date)}</option>`).join('')}</select>${button('next',icon('next'),'','Next week')}${button('today','Today','wk-today')}</div>
      <div class="wk-days">${dayButtons}</div>
      <div class="wk-summary"><span>Week ${week+1} of ${plan.weeks.length}</span><span>${done} of ${active.length} done</span></div>
      <div class="wk-agenda">${list}</div><details class="wk-week"><summary>All workouts this week</summary>${list||'<p>No sessions.</p>'}</details></section>
      <section class="wk-day" aria-label="Selected day">
      ${sessions.length>1?'<div class="wk-switch">'+sessions.map((x,i)=>`<button data-do="session:${i}" aria-pressed="${i===selected}">${icon(x.type)}${types[x.type]} ${x.optional?'· Optional':''}</button>`).join('')+'</div>':''}
      ${s?sessionPanel(s):'<h2>'+viewDate(date)+'</h2><p>No workout scheduled.</p>'}
      </section></div><footer>${data.local?'Local library':'Private account'} · ${button('manage','Manage plan & backups')}</footer>`;
    $('[data-do="prev"]').disabled=week===0;
    $('[data-do="next"]').disabled=week===plan.weeks.length-1;
  }
  function sessionPanel(s){
    const t=plan.templates[s.templateId],items=exercises(plan,s);
    const log=draft(s.id)?.log||logs[s.id]||{};
    const title=workoutTitle(s).split(' · ')[0];
    const meta=t?[t.time,items.length+' exercises',info(plan,s)]:[info(plan,s),s.optional?'Optional':''];
    return `<article class="wk-hero wk-${s.type}">${art(s.type)}<div>${viewDate(date)} · ${types[s.type]}</div><h2>${esc(title)}</h2>
      <p>${meta.filter(Boolean).map(esc).join(' · ')}</p>
      ${button('open',({'Done':'Review log','Draft':'Resume draft','In progress':'Continue workout'})[status(s)]||(s.type==='rest'?'Add a note':'Log workout') ,'wk-primary')}
      </article>
      ${[log.actualDistanceKm!=null?esc(log.actualDistanceKm)+' km logged':'',(log.durationMin??log.actualMinutes)!=null?esc(log.durationMin??log.actualMinutes)+' min logged':'',log.rpe!=null?'Effort '+esc(log.rpe)+'/10':'',log.changes?esc(log.changes):'',log.notes?esc(log.notes):''].filter(Boolean).map(v=>'<p class="wk-note">'+v+'</p>').join('')}
      ${items.length?`<div class="wk-sub"><h3>Exercises</h3><span>${items.reduce((n,e)=>n+setRows(log,e).filter(r=>r.checked).length,0)} sets logged</span></div>
      ${items.map((e,i)=>`<button class="wk-move" data-do="open:${i}"><b>${setRows(log,e).every(r=>r.checked)?icon('tick'):String(i+1).padStart(2,'0')}</b><span><strong>${esc(plan.exercises[e.exerciseId].name)}</strong><small>${e.sets} × ${esc(e.reps)} · ${esc(plan.exercises[e.exerciseId].group)}</small>${log.exerciseNotes?.[e.exerciseId]?'<small class="wk-memo">'+esc(log.exerciseNotes[e.exerciseId])+'</small>':''}</span>${icon('next')}</button>`).join('')}`:''}
      <details ${!items.length?'open':''}><summary>Session instructions</summary><p>${esc(s.description)}</p><p>${esc(t?.description)}</p></details>`;
  }

  function sheet(title,subtitle,body,actions){
    dialog.innerHTML=`<header><div><small>${esc(subtitle)}</small><h2 id="wk-title">${esc(title)}</h2></div>${button('close',icon('close'),'','Close')}</header>
      <div class="wk-scroll">${body}</div><div class="wk-foot"><div role="alert"></div><div class="wk-actions">${actions}</div></div>`;
    if(!dialog.open)dialog.showModal();
    dialog.querySelector('.wk-scroll').scrollTop=0;
  }
  const alert=message=>{dialog.querySelector('[role=alert]').textContent=message;};
  function manage(){
    trigger='manage';
    session=pending=null;
    sheet('Your plan',data.local?'Local library':'Private account',
      `${plan?`<h3>${esc(plan.meta.name)}</h3><p>${plan.weeks.length} weeks · ${Object.keys(logs).length} saved logs</p>
      <details><summary>Training guide</summary>${[...(Array.isArray(plan.runInstructions)?plan.runInstructions:[]),...Object.values(plan.safety||{}),plan.nutrition?.description,plan.crossTraining?.description,plan.sauna?.description].filter(Boolean).map(x=>'<p>'+esc(x)+'</p>').join('')}</details>
      ${button('backup','Download workout backup','wk-outline')}`:''}
      <h3>Import workouts</h3><p>Choose a Stride plan, a full Stride backup or a workout backup. Existing logs win when IDs match. Weight and account settings stay separate.</p>
      <input type="file" aria-label="Choose JSON file" accept=".json,application/json" id="wk-file">
      <details><summary>Paste JSON instead</summary><textarea aria-label="Plan JSON" id="wk-json" rows="4"></textarea></details>
      <div id="wk-preview"></div>`,button('preview','Preview import','wk-primary'));
  }
  async function preview(){
    const file=$('#wk-file').files[0];
    if(file?.size>3500000)throw Error('Choose a file under 3.5 MB.');
    const text=file?await file.text():$('#wk-json').value;
    if(!dialog.open||!$('#wk-preview'))return;
    pending=readImport(text,logs);
    const p=pending.plan,ids=new Set(days(p).flatMap(d=>d.sessions.map(s=>s.id)));
    const outside=Object.keys(pending.logs).filter(id=>!ids.has(id)).length;
    sheet('Review import','Plan and logs',`<h3>${esc(p.meta.name)}</h3><p>${p.weeks.length} weeks · ${ids.size} sessions · ${pending.added} new logs</p><p>${plan?'This replaces your schedule. ':''}Your saved logs stay in your library. ${outside?outside+' unmatched logs will only appear in backups.':''}</p>`,
      button('manage','Back')+button('import','Use this plan','wk-primary'));
  }
  function start(index){
    trigger=index===undefined?'open':'open:'+index;
    session=current().sessions[selected];
    const local=draft(session.id);
    entry=structuredClone(local?.log||logs[session.id]||{});
    entry.sets??={};entry.exerciseNotes??={};
    const items=exercises(plan,session);
    for(const e of items)entry.sets[e.exerciseId]=setRows(entry,e);
    step=index!==undefined?Number(index):items.findIndex(e=>entry.sets[e.exerciseId].some(r=>!r.checked));
    if(step<0||index===undefined&&entry.done)step=items.length;
    if(local&&local.revision!==revision&&JSON.stringify(local.base)!==JSON.stringify(logs[session.id])){
      sheet('Choose a copy','This workout changed','<p>The draft on this device differs from your latest save. Which would you like to edit?</p>',button('saved','Saved log')+button('resume','My draft','wk-primary'));
    }else editor();
  }
  function persist(){
    try{
      localStorage.setItem(draftKey(session.id),JSON.stringify({revision,base:logs[session.id],log:entry}));
      const hint=$('#wk-draft');if(hint)hint.textContent='Draft on this device';
    }catch{alert('Draft unavailable. Save before closing.');}
  }
  function previous(id){
    for(const d of days(plan).filter(d=>d.date<date).reverse()){
      for(const s of d.sessions){
        const l=logs[s.id],e=exercises(plan,s).find(x=>x.exerciseId===id);
        if(!l||!e)continue;
        const last=setRows(l,e).filter(r=>r.load||r.reps).map(r=>[r.load,r.reps].filter(Boolean).join(' × '));
        if(last.length)return '<p class="wk-last">Last · '+short(d.date)+' &nbsp; '+esc(last.join(' / '))+'</p>';
      }
    }
    return '';
  }
  const field=(k,title,mode='text')=>`<label>${title}<input data-field="${k}" inputmode="${mode}" value="${esc(entry[k])}" maxlength="${mode==='text'?200:28}"></label>`;
  function editor(){
    const items=exercises(plan,session),e=items[step],id=e?.exerciseId,x=plan.exercises[id];
    const summary=items.length===step;
    const actions=(step?button('back',icon('prev'),'wk-outline','Previous exercise'):'')+
      button('save','Save & close','wk-outline')+(summary?button('finish',entry.done?'Save changes':'Finish','wk-primary'):button('forward',step===items.length-1?'Review':'Next '+icon('next'),'wk-primary'));
    const note=`<label>Session notes<textarea rows="3" maxlength="4000" data-field="notes" placeholder="How did it feel? Any pain or changes?">${esc(entry.notes)}</textarea></label>`;
    let body;
    if(e){
      const rows=entry.sets[id],secs=/sec/i.test(e.reps);
      const name=id==='pull_assist'?'Assist kg':'Load kg';
      body=`<div class="wk-target">${e.sets} ${e.sets===1?'set':'sets'} × ${esc(e.reps)} <small>${esc(x.group)}</small></div>
      <div class="wk-meter" aria-hidden="true">${items.map((v,i)=>'<i class="'+(i===step?'here':entry.sets[v.exerciseId].every(r=>r.checked)?'checked':'')+'"></i>').join('')}</div>
      ${previous(id)}
      <div class="wk-sets"><small>Set</small><small>${name}</small><small>${secs?'Seconds':'Reps'}</small><small>Done</small>
      ${rows.map((r,i)=>`<b>${i+1}</b><input aria-label="Set ${i+1} ${name}" data-set="${i}" data-prop="load" inputmode="decimal" maxlength="32" placeholder="—" value="${esc(r.load)}">
      <input aria-label="Set ${i+1} ${secs?'seconds':'reps'}" data-set="${i}" data-prop="reps" inputmode="numeric" maxlength="32" placeholder="—" value="${esc(r.reps)}">
      <button type="button" data-do="tick:${i}" aria-label="Set ${i+1} done" aria-pressed="${!!r.checked}">${icon('tick')}</button>`).join('')}</div>
      <div class="wk-tools">${button('add','+ Set')}${button('body','BW','', 'Use body weight for blank loads')}${rows.length>e.sets?button('remove','− Set'):''}${rows.length>1?button('copy',icon('copy')+' Copy first set'):''}</div>
      <label>Exercise note<textarea rows="2" maxlength="1000" data-exnote placeholder="Seat setting, effort, reps left…">${esc(entry.exerciseNotes[id])}</textarea></label>
      <details><summary>Technique & equipment</summary><p>${esc(x.equipment)}</p>${[...(x.cues||[]),x.note].filter(Boolean).map(c=>'<p>'+esc(c)+'</p>').join('')}</details>`;
    }else{
      const total=items.flatMap(ex=>entry.sets[ex.exerciseId]);
      body=`${total.length?'<p class="wk-target">'+total.filter(r=>r.checked).length+' of '+total.length+' sets checked</p>':'<p>'+esc(session.description)+'</p>'}
        <div class="wk-fields">${session.type==='run'?field('actualDistanceKm','Distance · km','decimal'):''}
        ${session.type!=='rest'?field(session.type==='run'?'durationMin':'actualMinutes','Minutes','decimal')+field('rpe','Effort · 1–10','numeric'):''}
        ${field('saunaMinutes','Sauna · min','numeric')}</div>
        ${session.type==='run'?field('continuousMin','Longest comfortable jog · min','decimal'):''}
        ${session.type!=='rest'?field('changes','Changes or discomfort'):''}${note}
        ${items.map((v,i)=>button('jump:'+i,esc(plan.exercises[v.exerciseId].name)+' <small>'+entry.sets[v.exerciseId].filter(r=>r.checked).length+'/'+entry.sets[v.exerciseId].length+'</small>','wk-review')).join('')}
        ${entry.done?button('reopen','Mark in progress'):''}`;
    }
    sheet(e?x.name:items.length?'Session review':session.title,(e?'Exercise '+(step+1)+' of '+items.length+' · ':'')+short(date),body+
      '<small id="wk-draft" role="status">'+(draft(session.id)?'Draft on this device':'')+'</small>',actions);
    if(e)$('.wk-tools').insertAdjacentHTML('afterend',button('review','Session notes & review '+icon('next'),'wk-review'));
  }
  async function save(action){
    if(busy)return;
    const importing=action==='import';
    let change;
    if(importing)change={action,plan:pending.plan,logs:pending.logs};
    else{
      const log=structuredClone(entry);
      for(const k of ['actualDistanceKm','durationMin','actualMinutes','saunaMinutes','continuousMin','rpe']){
        if(log[k]==null||log[k]===''){delete log[k];continue;}
        const n=Number(String(log[k]).replace(',','.'));
        if(!Number.isFinite(n)||n<0||(k==='rpe'&&(!Number.isInteger(n)||n<1||n>10))){
          step=exercises(plan,session).length;editor();throw Error(k==='rpe'?'Enter effort from 1 to 10.':'Check distance and minutes.');
        }
        log[k]=n;
      }
      log.sessionDate??=date;
      log.snapshot??={date,title:session.title,type:session.type};
      log.done=action==='finish'||!!log.done;
      if(log.done)log.completedAt??=new Date().toISOString();
      else delete log.completedAt;
      change={action:'log',id:session.id,log};
    }
    busy=true;
    dialog.querySelectorAll('input,textarea,button').forEach(el=>el.disabled=true);
    alert('Saving…');
    try{
      const saved=await privateJson(route.endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...change,owner,revision})});
      if(signal.aborted)return;
      ({plan,logs,revision}=saved);
      if(importing)chooseDate(today());
      else try{localStorage.removeItem(draftKey(session.id));}catch{}
      dialog.close();notify(importing?'Plan imported':'Workout saved');
    }finally{
      busy=false;dialog.querySelectorAll('input,textarea,button').forEach(el=>el.disabled=false);
    }
  }
  dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
  dialog.addEventListener('close',()=>{session=null;pending=null;render();
    if(trigger)root.querySelector('[data-do="'+trigger+'"]')?.focus({preventScroll:true});});
  root.addEventListener('change',e=>{
    if(e.target.matches('select')){chooseDate(plan.weeks[Number(e.target.value)].start);render();}
  });
  root.addEventListener('input',({target:t})=>{
    if(!session)return;
    const id=exercises(plan,session)[step]?.exerciseId;
    if(t.dataset.field)entry[t.dataset.field]=t.value;
    else if(t.dataset.prop)entry.sets[id][t.dataset.set][t.dataset.prop]=t.value;
    else if(t.hasAttribute('data-exnote'))entry.exerciseNotes[id]=t.value;
    else return;
    persist();
  });
  root.addEventListener('click',async event=>{
    const b=event.target.closest('[data-do]');
    if(!b||busy)return;
    const [a,i,j]=b.dataset.do.split(':');
    try{
      if(a==='manage')return manage();
      if(a==='preview')return await preview();
      if(a==='backup'){
        const link=document.createElement('a');
        link.download='workouts-'+today()+'.json';
        link.href=URL.createObjectURL(new Blob([JSON.stringify({kind:'mfa-workouts',plan,logs})],{type:'application/json'}));
        link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);return;
      }
      if(a==='close')return dialog.close();
      if(a==='open')return start(i);
      if(['import','save','finish'].includes(a))return await save(a);
      if(session){
        const items=exercises(plan,session),e=items[step],rows=entry.sets[e?.exerciseId];
        if(a==='tick'){
          rows[i].checked=!rows[i].checked;b.setAttribute('aria-pressed',String(rows[i].checked));persist();return;
        }
        if(a==='add'&&rows.length<40)rows.push({load:'',reps:'',checked:false});
        if(a==='remove'&&rows.length>e.sets){
          if(Object.values(rows.at(-1)).some(Boolean)&&!confirm('Remove the last set?'))return;
          rows.pop();
        }
        if(a==='body')for(const row of rows)row.load||='BW';
        if(a==='copy')for(const row of rows.slice(1))if(!row.checked){row.load||=rows[0].load;row.reps||=rows[0].reps;}
        if(a==='reopen')entry.done=false;
        if(['add','remove','copy','reopen','body'].includes(a))persist();
        if(a==='saved'){localStorage.removeItem(draftKey(session.id));return start();}
        if(a==='forward')step++;
        if(a==='back')step--;
        if(a==='review')step=items.length;
        if(a==='jump')step=Number(i);
        return editor();
      }
      if(a==='today')chooseDate(today());
      if(a==='prev'||a==='next')chooseDate(plan.weeks[week+(a==='prev'?-1:1)].days[plan.weeks[week].days.indexOf(current())].date);
      if(a==='day'||a==='pick'){date=plan.weeks[week].days[i].date;selected=Number(j||0);}
      if(a==='session')selected=Number(i);
      render();
      if(a==='pick')$('.wk-day').scrollIntoView({block:'nearest',behavior:'instant'});
      root.querySelector('[data-do="'+b.dataset.do+'"]')?.focus({preventScroll:true});
    }catch(error){if(dialog.open)alert(error.message);else notify(error.message);}
  });
  if(plan)chooseDate(date);
  render();
}
