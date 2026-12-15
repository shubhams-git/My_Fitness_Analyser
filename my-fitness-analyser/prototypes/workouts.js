import {privateJson} from './session.js';
import {days,readImport,setRows,setProgress as progress} from './workout-model.js';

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
 plus:'M12 5v14M5 12h14',note:'M4 4h16v12l-4 4H4zM8 9h8m-8 5h4m4 6v-4h4',list:'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11',
 tick:'m5 12 4 4L19 6',plan:'M4 5h16v16H4zM8 3v4m8-4v4M4 10h16m-12 5h2m4 0h2',copy:'M8 8h12v13H8zM4 16H3V3h12v1',
 upload:'M12 16V3m-5 5 5-5 5 5M3 15v6h18v-6',down:'m6 9 6 6 6-6'};
const icon=k=>`<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[k]||paths.cardio}"/></svg>`;
const button=(act,text,cls='',label='')=>`<button type="button" data-do="${act}" class="${cls}" ${label?'aria-label="'+esc(label)+'"':''}>${text}</button>`;
const sets=t=>t.exercises.reduce((a,e)=>a+e.sets,0);
const info=(p,s)=>s.type==='strength'?sets(p.templates[s.templateId])+' sets':s.type==='run'?s.distanceKm+' km':s.minutes?s.minutes+' min':'';
const exercises=(p,s)=>p.templates[s.templateId]?.exercises||[];
const viewDate=d=>fmt(d,{weekday:'long',day:'numeric',month:'short'});
const plural=(n,word)=>n+' '+word+(n===1?'':'s');
const assist=(id,x)=>id==='pull_assist'||/assisted pull[- ]?up/i.test(x.name);
const range=w=>short(w.start)+' – '+short(w.days[6].date);
export function mountWorkouts({root,data,route,signal}){
  let {plan,logs,revision}=data;
  const owner=data.viewer?.id||'local';
  const $=selector=>root.querySelector(selector);
  let date=today(),selected=0,week,entry,session,step,pending,trigger,busy=false;
  const draftKey=id=>'mfa-private:'+owner+':workout:'+id;
  function draft(id){try{return JSON.parse(localStorage.getItem(draftKey(id)));}catch{return null;}}
  function status(s){
    if(draft(s.id))return 'Draft';
    const log=logs[s.id];
    if(!log)return '';
    if(!log.done)return 'In progress';
    return exercises(plan,s).some(e=>setRows(log,e).some(r=>!r.checked))?'Partial':'Done';
  }
  const wide=matchMedia('(min-width: 861px)');
  wide.addEventListener('change',()=>{
    const list=$('.wk-week');
    if(list)list.open=wide.matches;
  },{signal});
  root.innerHTML='<main class="wk"><div id="wk-body"></div><dialog aria-labelledby="wk-title"></dialog><p class="wk-notice" role="status"></p></main>';
  const dialog=$('dialog');
  const notify=text=>{$('.wk-notice').textContent=text;setTimeout(()=>{if($('.wk-notice')?.textContent===text)$('.wk-notice').textContent='';},3700);};
  function chooseDate(key){
    const calendar=days(plan);
    date=calendar.find(d=>d.date>=key)?.date||calendar.at(-1).date;
    week=plan.weeks.findIndex(w=>w.days.some(d=>d.date===date));
    selected=0;
  }
  function latestDraft(){
    let latest;
    try{
      const keys=Object.keys(localStorage).filter(k=>k.startsWith(draftKey('')));
      if(!keys.length)return;
      const ids=new Set(keys.map(k=>k.slice(draftKey('').length)));
      for(const d of days(plan))for(const s of d.sessions){
        if(!ids.has(s.id))continue;
        const saved=draft(s.id);
        if(saved?.log&&(!latest||saved.edited>latest.edited))latest={date:d.date,id:s.id,edited:saved.edited,type:s.type};
      }
    }catch{}
    return latest;
  }
  const current=()=>plan.weeks[week].days.find(d=>d.date===date);
  function render(){
    const container=$('#wk-body');
    if(!plan){
      container.innerHTML=`<header class="wk-top"><h1>Workouts</h1></header>
        <section class="wk-empty">${icon('plan')}<h2>Bring in your training plan</h2>
        <p>Choose a Stride plan or a backup with your past sessions. You can check the schedule before importing.</p>
        ${button('manage','Import plan '+icon('upload'),'wk-primary')}</section>`;
      return;
    }
    const w=plan.weeks[week],sessions=current().sessions,s=sessions[selected];
    const resume=latestDraft();
    const work=w.days.flatMap(d=>d.sessions.filter(x=>x.type!=='rest'));
    const required=work.filter(x=>!x.optional);
    const label=required.length?required.length+' planned':'';
    const summary=[label,work.length-required.length?(work.length-required.length)+' optional':''].filter(Boolean).join(' · ');
    const dayButtons=w.days.map((d,i)=>{
      const active=d.sessions.filter(x=>x.type!=='rest');
      const complete=active.length&&active.every(x=>status(x)==='Done');
      const name=d.sessions.map(x=>[types[x.type],x.optional?'optional':'',status(x)].filter(Boolean).join(' ')).join(', ');
      return `<button data-do="day:${i}" aria-label="${viewDate(d.date)}, ${name||'No sessions'}" aria-pressed="${date===d.date}" ${today()===d.date?'aria-current="date"':''}>
        <small>${dayName(d.date)}</small><b>${Number(d.date.slice(-2))}</b>
        <span>${complete?icon('tick'):d.sessions.slice(0,2).map(x=>icon(x.type)).join('')||'–'}</span></button>`;
    }).join('');
    const list=w.days.map((d,i)=>d.sessions.map((x,j)=>`<button class="wk-row" data-do="pick:${i}:${j}" aria-pressed="${date===d.date&&j===selected}">
      <span>${dayName(d.date)} ${Number(d.date.slice(-2))}</span>${icon(x.type)}
      <strong>${esc(x.type==='strength'?workoutTitle(x):types[x.type])}${x.optional?' · Optional':''}</strong>
      <small>${status(x)||info(plan,x)}</small></button>`).join('')).join('');
    container.innerHTML=`<header class="wk-top"><h1>Workouts</h1>${button('manage',icon('plan')+' My plan','wk-outline')}</header>
      ${resume&&resume.id!==s?.id?button('locate','Resume '+types[resume.type].toLowerCase()+' draft · '+short(resume.date)+icon('next'),'wk-locate'):''}
      <div class="wk-layout"><section class="wk-calendar" aria-label="Schedule">
      <div class="wk-range">${button('prev',icon('prev'),'','Previous week')}
        <label class="wk-picker">${range(w)} ${icon('down')}<select aria-label="Choose week">${plan.weeks.map((v,i)=>`<option value="${i}" ${week===i?'selected':''}>Week ${i+1} · ${range(v)}</option>`).join('')}</select></label>
        ${button('next',icon('next'),'','Next week')}${button('today','Today','wk-today')}</div>
      <div class="wk-days">${dayButtons}</div>
      <details class="wk-week" ${wide.matches?'open':''}>
        <summary>${icon('list')} Week ${week+1} of ${plan.weeks.length} <small>${summary}</small>${icon('down')}</summary>
        ${list||'<p>No sessions this week.</p>'}</details></section>
      <section class="wk-day" aria-label="Selected day">
      ${sessions.length>1?'<div class="wk-switch">'+sessions.map((x,i)=>`<button data-do="session:${i}" aria-pressed="${i===selected}">${icon(x.type)}${types[x.type]}${x.optional?' · Optional':''}</button>`).join('')+'</div>':''}
      ${s?sessionPanel(s):'<h2>'+viewDate(date)+'</h2><p>No workout scheduled.</p>'}
      </section></div><footer>${button('manage',esc(plan.meta.name)+icon('next'))}<small>${data.local?'Local library':'Private account'}</small></footer>`;
    $('[data-do="prev"]').disabled=week===0;
    $('[data-do="next"]').disabled=week===plan.weeks.length-1;
    $('[data-do="today"]').disabled=!days(plan).some(d=>d.date===today());
  }

  function sessionPanel(s){
    const t=plan.templates[s.templateId],items=exercises(plan,s);
    const log=draft(s.id)?.log||logs[s.id]||{};
    const title=t?workoutTitle(s):s.title;
    const meta=t?[t.time,plural(items.length,'exercise'),info(plan,s)]:[info(plan,s)];
    const rows=items.map(e=>setRows(log,e));
    const count=progress(rows.flat());
    const notes=[log.actualDistanceKm!=null?esc(log.actualDistanceKm)+' km':'',(log.durationMin??log.actualMinutes)!=null?esc(log.durationMin??log.actualMinutes)+' min':'',log.rpe!=null?'Effort '+esc(log.rpe)+'/10':''].filter(Boolean).join(' · ');
    const action=({'Done':'Review log','Partial':'Review partial log','Draft':'Resume draft','In progress':'Continue workout'})[status(s)]||(t?'Start workout':s.type==='rest'?'Add a note':'Log '+types[s.type].toLowerCase());
    return `<article class="wk-session">
        <h2>${esc(title)}</h2>
        <p class="wk-meta">${icon(s.type)}${[short(date),...meta,s.optional?'Optional':''].filter(Boolean).map(esc).join(' · ')}</p>
        <div class="wk-start">${button('open',action+icon('next'),'wk-primary')}
          ${t&&!log.done?button('summary',icon('note')+' Review','wk-outline','Review session and add notes'):''}</div>
        ${[notes,esc(log.changes),esc(log.notes)].filter(Boolean).map(v=>'<p class="wk-note">'+v+'</p>').join('')}
      </article>
      ${items.length?`<div class="wk-sub"><h3>Exercises</h3><span>${count.checked} of ${count.total} sets checked</span></div>
      ${items.map((e,i)=>{
        const x=plan.exercises[e.exerciseId],p=progress(rows[i]),done=p.checked===p.total;
        const values=rows[i].filter(r=>r.load||r.reps).map(r=>[r.load?esc(r.load)+(/^[0-9.,]+$/.test(r.load)?' kg':''):'',r.reps?esc(r.reps)+(/sec/i.test(e.reps)?' s':' reps'):''].filter(Boolean).join(' × ')).join(' / ');
        return `<button class="wk-move" data-do="open:${i}"><b>${String(i+1).padStart(2,'0')}</b>
          <span><strong>${esc(x.name)}</strong><small>${e.sets} × ${esc(e.reps)}${x.group?' · '+esc(x.group):''}</small>
          ${values?'<small class="wk-values">'+values+'</small>':''}
          ${log.exerciseNotes?.[e.exerciseId]?'<small class="wk-memo">'+esc(log.exerciseNotes[e.exerciseId])+'</small>':''}</span>
          <span class="wk-done" role="img" aria-label="${p.checked} of ${p.total} checked">${done?icon('tick'):p.checked+'/'+p.total}</span>${icon('next')}</button>`;
      }).join('')}`:''}
      <details class="wk-instructions" ${!items.length?'open':''}><summary>Session instructions ${icon('down')}</summary><p>${esc(s.description)}</p><p>${esc(t?.description)}</p></details>`;
  }
  function sheet(title,subtitle,body,actions){
    dialog.innerHTML=`<header><div><h2 tabindex="-1" id="wk-title">${esc(title)}</h2><small>${esc(subtitle)}</small></div>${button('close',icon('close'),'','Close')}</header>
      <div class="wk-scroll">${body}</div><div class="wk-foot"><div role="alert" id="wk-error"></div><div class="wk-actions">${actions}</div></div>`;
    if(!dialog.open)dialog.showModal();
    dialog.querySelector('.wk-scroll').scrollTop=0;
    $('#wk-title').focus({preventScroll:true});
    dialog.scrollTop=0;
  }
  const alert=message=>{dialog.querySelector('[role=alert]').textContent=message;};
  function manage(){
    trigger='manage';
    session=pending=null;
    sheet('Your plan',data.local?'Local library':'Private account',
      `${plan?`<h3>${esc(plan.meta.name)}</h3><p>${plan.weeks.length} weeks · ${Object.keys(logs).length} saved logs</p>
      <details><summary>Training guide ${icon('down')}</summary>${[...(Array.isArray(plan.runInstructions)?plan.runInstructions:[]),...Object.values(plan.safety||{}),plan.nutrition?.description,plan.crossTraining?.description,plan.sauna?.description].filter(Boolean).map(x=>'<p>'+esc(x)+'</p>').join('')}</details>
      ${button('backup','Download plan & saved logs','wk-outline')}`:''}
      <h3>${plan?'Replace schedule':'Import workouts'}</h3><p>Choose a Stride plan, a full Stride backup or a workout backup. Existing logs win when IDs match. Weight and account settings stay separate.</p>
      <input type="file" aria-label="Choose JSON file" accept=".json,application/json" id="wk-file">
      <details><summary>Paste JSON instead ${icon('down')}</summary><textarea aria-label="Plan JSON" id="wk-json" rows="4"></textarea></details>
      <div id="wk-preview"></div>`,button('preview','Preview import','wk-primary'));
  }
  async function preview(){
    const file=$('#wk-file').files[0];
    if(file?.size>3500000)throw Error('Choose a file under 3.5 MB.');
    const text=file?await file.text():$('#wk-json').value;
    if(!dialog.open||!$('#wk-preview'))return;
    if(!text.trim())throw Error("Choose a JSON file or paste your plan first.");
    pending=readImport(text,logs);
    const p=pending.plan,ids=new Set(days(p).flatMap(d=>d.sessions.map(s=>s.id)));
    const outside=Object.keys(pending.logs).filter(id=>!ids.has(id)).length;
    sheet('Review import','Plan and logs',`<h3>${esc(p.meta.name)}</h3><p>${p.weeks.length} weeks · ${ids.size} sessions · ${pending.added} new logs</p><p>${plan?'This replaces your schedule. ':''}Your saved logs stay in your library. ${outside?outside+' unmatched logs will only appear in backups.':''}</p>`,
      button('manage','Back')+button('import','Use this plan','wk-primary'));
  }
  function start(index){
    trigger=index===undefined?'open':index==='review'?'summary':'open:'+index;
    unsaved=false;
    session=current().sessions[selected];
    const local=draft(session.id);
    entry=structuredClone(local?.log||logs[session.id]||{});
    entry.sets??={};entry.exerciseNotes??={};
    const items=exercises(plan,session);
    for(const e of items)entry.sets[e.exerciseId]=setRows(entry,e);
    step=index!==undefined?Number(index):items.findIndex(e=>entry.sets[e.exerciseId].some(r=>!r.checked));
    if(step<0||index==='review'||index===undefined&&entry.done)step=items.length;
    if(index===undefined&&local?.position){
      const pos=items.findIndex(e=>e.exerciseId===local.position.exercise);
      if(local.position.review)step=items.length;
      else if(pos>=0)step=pos;
    }
    if(local&&local.revision!==revision&&JSON.stringify(local.base)!==JSON.stringify(logs[session.id])){
      sheet('Choose a copy','This workout changed','<p>The draft on this device differs from your latest save. Which would you like to edit?</p>',button('saved','Saved log')+button('resume','My draft','wk-primary'));
    }else editor();
  }
  function persist(){
    try{
      const position={exercise:exercises(plan,session)[step]?.exerciseId,review:step===exercises(plan,session).length};
      localStorage.setItem(draftKey(session.id),JSON.stringify({revision,base:logs[session.id],log:entry,edited:Date.now(),position}));
      unsaved=false;
      const hint=$('#wk-draft');if(hint)hint.textContent='Draft on this device';
      const discard=$('[data-do="discard"]');
      if(discard)discard.hidden=false;
    }catch{unsaved=true;alert('Draft unavailable. Save before closing.');}
  }
  function previous(id){
    for(const d of days(plan).filter(d=>d.date<date).reverse()){
      for(const s of d.sessions){
        const l=logs[s.id],e=exercises(plan,s).find(x=>x.exerciseId===id);
        if(!l||!e)continue;
        const rows=setRows(l,e);
        if(rows.some(r=>r.load||r.reps))return {when:short(d.date),rows};
      }
    }
  }
  const field=(k,title,mode='text')=>`<label>${title}<input data-field="${k}" inputmode="${mode}" value="${esc(entry[k])}" maxlength="${mode==='text'?200:28}"></label>`;
  let unsaved=false;
  function editor(){
    const items=exercises(plan,session),e=items[step],id=e?.exerciseId,x=plan.exercises[id];
    const summary=items.length===step;
    const totals=progress(items.flatMap(v=>entry.sets[v.exerciseId]));
    const partial=summary&&!entry.done&&totals.checked<totals.total;
    const finish=entry.done?'Save changes':partial?'Finish early':'Finish';
    const actions=(step?button('back',icon('prev'),'wk-outline','Previous exercise'):'')+
      button('save','Save & close','wk-outline')+(summary?button('finish',finish,'wk-primary'):button('forward',step===items.length-1?'Review':'Next '+icon('next'),'wk-primary'));
    const note=`<label>Session notes<textarea rows="2" maxlength="4000" data-field="notes" placeholder="How did it feel?">${esc(entry.notes)}</textarea></label>`;
    let body;
    if(e){
      const rows=entry.sets[id],secs=/sec/i.test(e.reps);
      const name=assist(id,x)?'Assist kg':'Load kg';
      const last=previous(id);
      const target=plural(e.sets,'set')+' × '+esc(e.reps);
      body=`<div class="wk-target"><strong>${target}</strong><small>${esc(x.group)}</small></div>
        ${last?`<details class="wk-last"><summary>Last time · ${last.when}${icon('down')}</summary>
        ${last.rows.map((r,i)=>!r.load&&!r.reps?'':'<p>Set '+(i+1)+' · '+[r.load?esc(r.load)+(/^[0-9.,]+$/.test(r.load)?' kg':''):'',r.reps?esc(r.reps)+(secs?' s':' reps'):''].filter(Boolean).join(' × ')+(r.checked?'':' · Unchecked')+'</p>').join('')}
        ${button('last','Fill blank sets from last time','wk-outline')}</details>`:''}
        <div class="wk-sets"><small>Set</small><small>${name}</small><small>${secs?'Seconds':'Reps'}</small><small>Done</small>
        ${rows.map((r,i)=>`<b>${i+1}</b><input aria-label="Set ${i+1} ${name}" data-set="${i}" data-prop="load" inputmode="decimal" maxlength="32" placeholder="—" value="${esc(r.load)}">
        <input aria-label="Set ${i+1} ${secs?'seconds':'reps'}" data-set="${i}" data-prop="reps" inputmode="numeric" maxlength="32" placeholder="—" value="${esc(r.reps)}">
        <button type="button" data-do="tick:${i}" aria-label="Set ${i+1} done" aria-pressed="${!!r.checked}">${icon('tick')}</button>`).join('')}</div>
        <div class="wk-tools">${rows.length<40?button('add',icon('plus')+' Set'):''}${rows.length>e.sets?button('remove','− Set'):''}
        ${button('body','Bodyweight','','Use body weight for blank loads')}${rows.length>1?button('copy',icon('copy')+' Copy first'):''}</div>
        <label>Exercise note<textarea rows="2" maxlength="1000" data-exnote placeholder="Seat, reps left, adjustments…">${esc(entry.exerciseNotes[id])}</textarea></label>
        <details><summary>Technique & equipment ${icon('down')}</summary><p>${esc(x.equipment)}</p>${[...(x.cues||[]),x.note].filter(Boolean).map(c=>'<p>'+esc(c)+'</p>').join('')}</details>
        ${button('review','Session notes & review '+icon('next'),'wk-review')}`;
    }else{
      const remaining=items.filter(v=>entry.sets[v.exerciseId].some(r=>!r.checked));
      const jump=v=>{
        const p=progress(entry.sets[v.exerciseId]);
        return button('jump:'+items.indexOf(v),esc(plan.exercises[v.exerciseId].name)+' <small>'+p.checked+'/'+p.total+'</small>','wk-review');
      };
      body=`${items.length?`<div class="wk-target"><strong>${totals.checked} of ${totals.total} sets checked</strong><small>${totals.entered} with data</small></div>
          <details class="wk-exceptions" ${remaining.length&&remaining.length<=3?'open':''}><summary>${remaining.length?plural(remaining.length,'exercise')+' with unchecked sets':'All exercises checked'}${icon('down')}</summary>
            ${(remaining.length?remaining:items).map(jump).join('')}</details>
          ${remaining.length&&remaining.length<items.length?'<details><summary>Completed exercises'+icon('down')+'</summary>'+items.filter(v=>!remaining.includes(v)).map(jump).join('')+'</details>':''}`:'<p>'+esc(session.description)+'</p>'}
        <div class="wk-fields">${session.type==='run'?field('actualDistanceKm','Distance · km','decimal'):''}
        ${session.type!=='rest'?field(session.type==='run'?'durationMin':'actualMinutes','Minutes','decimal')+field('rpe','Effort · 1–10','numeric'):''}
        ${session.type==='run'?field('continuousMin','Longest jog · min','decimal'):''}</div>
        ${session.type!=='rest'?field('changes','Changes or discomfort'):''}${note}
        <details ${entry.saunaMinutes!=null?'open':''}><summary>Sauna ${icon('down')}</summary>${field('saunaMinutes','Sauna · min','numeric')}</details>
        ${entry.done?button('reopen','Mark in progress','wk-outline'):''}`;
    }
    const hint=unsaved?'Unsaved edits':draft(session.id)?'Draft on this device':logs[session.id]?'Saved log':'Edits stay on this device until saved';
    sheet(e?x.name:items.length?'Session review':session.title,(e?'Exercise '+(step+1)+' of '+items.length+' · ':'')+viewDate(date),body,actions);
    $('.wk-foot').insertAdjacentHTML('afterbegin','<div class="wk-save-state"><small id="wk-draft" role="status">'+hint+'</small>'+button('discard','Discard draft')+'</div>');
    $('[data-do="discard"]').hidden=!draft(session.id);
    if(unsaved)alert('Draft unavailable. Save before closing.');
  }
  async function save(action,confirmed=false){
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
          step=exercises(plan,session).length;
          editor();
          const input=$('[data-field="'+k+'"]');
          if(input){
            const detail=input.closest('details');
            if(detail)detail.open=true;
            input.setAttribute('aria-invalid','true');
            input.setAttribute('aria-describedby','wk-error');
            input.focus();
          }
          throw Error(k==='rpe'?'Enter effort from 1 to 10.':'Enter a non-negative number for '+({actualDistanceKm:'distance',continuousMin:'longest jog',saunaMinutes:'sauna time'}[k]||'minutes')+'.');
        }
        log[k]=n;
      }
      const totals=progress(exercises(plan,session).flatMap(e=>entry.sets[e.exerciseId]));
      if(action==='finish'&&!entry.done&&!confirmed&&totals.checked<totals.total){
        sheet('Finish early?',viewDate(date),'<p>'+totals.checked+' of '+totals.total+' sets checked. Finishing saves your entries and leaves the other sets unchecked. You can reopen this session later.</p>',
          button('return','Keep editing','wk-outline')+button('partial','Finish early','wk-primary'));
        return;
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
      unsaved=false;
      dialog.close();notify(importing?'Plan imported':types[session.type]+' saved · '+short(date));
    }finally{
      busy=false;dialog.querySelectorAll('input,textarea,button').forEach(el=>el.disabled=false);
    }
  }
  const canClose=()=>!busy&&(!unsaved||confirm('This draft could not be stored. Close and lose unsaved changes?'));
  dialog.addEventListener('cancel',e=>{if(!canClose())e.preventDefault();});
  dialog.addEventListener('close',()=>{session=null;pending=null;render();
    if(trigger)root.querySelector('[data-do="'+trigger+'"]')?.focus({preventScroll:true});});
  root.addEventListener('change',e=>{
    if(e.target.matches('select')){chooseDate(plan.weeks[Number(e.target.value)].start);render();$('.wk-picker select').focus({preventScroll:true});}
  });
  root.addEventListener('input',({target:t})=>{
    if(!session)return;
    const id=exercises(plan,session)[step]?.exerciseId;
    if(t.dataset.field){
      entry[t.dataset.field]=t.value;
      if(t.hasAttribute('aria-invalid')){
        t.removeAttribute('aria-invalid');
        t.removeAttribute('aria-describedby');
        alert('');
      }
    }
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
      if(a==='close'){if(canClose())dialog.close();return;}
      if(a==='locate'){
        const last=latestDraft();
        if(!last)return render();
        chooseDate(last.date);
        selected=current().sessions.findIndex(s=>s.id===last.id);
        render();return start();
      }
      if(a==='summary')return start('review');
      if(a==='discard'){
        if(confirm('Discard this device draft? Your saved log will stay unchanged.')){
          localStorage.removeItem(draftKey(session.id));
          dialog.close();
        }
        return;
      }
      if(a==='partial')return await save('finish',true);
      if(a==='return')return editor();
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
        if(a==='last'){
          const prior=previous(e.exerciseId).rows;
          rows.forEach((row,n)=>{
            if(!row.checked&&!row.load&&!row.reps&&prior[n]){row.load=prior[n].load||'';row.reps=prior[n].reps||'';}
          });
        }
        if(a==='reopen')entry.done=false;
        if(['add','remove','copy','reopen','body','last'].includes(a)){
          persist();editor();
          const focus=a==='add'?'[data-set="'+(rows.length-1)+'"]':a==='last'?'[data-set="0"]':'[data-do="'+a+'"]';
          ($(focus)||$('[data-do="add"]')||$('#wk-title')).focus();
          return;
        }
        if(a==='saved'){
          if(!confirm('Discard the local draft and open the saved log?'))return;
          localStorage.removeItem(draftKey(session.id));return start();
        }
        if(a==='forward')step++;
        if(a==='back')step--;
        if(a==='review')step=items.length;
        if(a==='jump')step=Number(i);
        if(draft(session.id)&&['forward','back','jump','review','resume'].includes(a))persist();
        return editor();
      }
      if(a==='today')chooseDate(today());
      if(a==='prev'||a==='next')chooseDate(plan.weeks[week+(a==='prev'?-1:1)].days[plan.weeks[week].days.indexOf(current())].date);
      if(a==='day'||a==='pick'){date=plan.weeks[week].days[i].date;selected=Number(j||0);}
      if(a==='session')selected=Number(i);
      render();
      if(a==='pick'){
        const heading=$('.wk-day h2');
        heading.tabIndex=-1;
        heading.focus({preventScroll:true});
        return $('.wk-day').scrollIntoView({block:'nearest',behavior:'instant'});
      }
      root.querySelector('[data-do="'+b.dataset.do+'"]')?.focus({preventScroll:true});
    }catch(error){if(dialog.open)alert(error.message);else notify(error.message);}
  });
  if(plan)chooseDate(date);
  render();
}
