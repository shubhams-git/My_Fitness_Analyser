import {shiftDay} from './goal-model.js';
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date=d=>new Date(d+'T12:00Z').toLocaleDateString('en-AU',{day:'numeric',month:'short',timeZone:'UTC'});
const workout=r=>'/training?view=workouts&amp;day='+r.date+'&amp;session='+encodeURIComponent(r.id);
const states={unlogged:'No log',partial:'Partial log',recorded:'Watch match',done:'Logged',planned:'Planned',rest:'Rest'};
const labels={run:'Run',strength:'Strength',rest:'Recovery',cardio:'Cardio',conditioning:'Conditioning'};
const rowsFor=(data,day)=>data.hybrid?.rows.filter(r=>r.date===day)??[];
const strength=r=>r.type==='strength';
const recorded=r=>r.status==='done'||r.status==='partial'&&r.checked>0;
const describe=r=>r.distanceKm?r.distanceKm+' km':strength(r)?r.checked+' of '+r.plannedSets+' sets':r.minutes?r.minutes+' min':'';
const legend=(tag,copy)=>`<span><i class="hy-dot hy-${tag}"></i>${copy}</span>`;
const cssClass=r=>recorded(r)?'lift':r.status==='recorded'?'watch':r.status==='unlogged'?'missing':'plan';

export function trainingHero(data,detail){
 const {anchor,hybrid:h}=data;
 const today=rowsFor(data,anchor),main=today.find(s=>!s.optional&&!recorded(s))??today[0];
 if(!main||h.phase==='running')return '';
 const days=Array.from({length:7},(_,i)=>shiftDay(h.weekStart,i));
 const run=data.latestSession?.run?data.latestSession:data.sessions.find(s=>s.run);
 const through=h.rows.filter(r=>r.date>=h.weekStart&&r.date<=anchor&&!r.optional&&r.type!=='rest');
 const open=through.filter(r=>r.status==='unlogged').length;
 const label=main.status==='done'?'View log':main.status==='rest'?'View plan':main.status==='partial'?'Review workout':'Open workout';
 return `<section class="td-latest hy-lead" aria-labelledby="hy-today">
 <div class="td-section-top"><h2 id="hy-today">Today · ${labels[main.type]}</h2><span>${h.blockStart?'Run block from '+date(h.blockStart):'Hybrid training'}</span></div>
 <h3>${esc(main.title)}</h3>
 <div class="hy-prescription">${strength(main)?main.plannedSets+' working sets · '+main.checked+' checked':states[main.status]}${today.filter(s=>s.id!==main.id).map(s=>` · <a href="${workout(s)}">${s.optional?'Optional ':''}${esc(describe(s))} ${labels[s.type].toLowerCase()}</a>`).join('')}</div>
 <div class="hy-days" aria-label="Your training week">${days.map((d,i)=>{
   const rows=rowsFor(data,d),r=rows[0],copy=rows.map(s=>labels[s.type]+', '+states[s.status]).join(' and ');
   return r?`<a href="${workout(r)}" ${anchor===d?'aria-current="date"':''} aria-label="${date(d)}, ${copy}"><small>${['Mon','Tue','Wed','Thu','Fri','Sat','Sun'][i]}</small><b>${Number(d.slice(8))}</b><span>${rows.map(s=>`<i class="hy-dot hy-${s.type==='rest'?'rest':cssClass(s)}"></i>`).join('')}</span></a>`:'<span></span>';
 }).join('')}</div>
 <div class="hy-week-key">${legend('lift','Logged')}${legend('plan','Planned')}${open?legend('missing',open+' unlogged'):''}${through.some(r=>r.status==='recorded')?legend('watch','Watch match'):''}</div>
 <div class="td-latest-actions"><a class="primary-button" href="${workout(main)}">${label}</a>
 ${run?.run&&!run.checkinComplete?`<a class="text-button" href="${detail(run)}&amp;edit=1#checkin">Check in · ${date(run.date)} run</a>`:''}</div></section>`;
}

export function trainingCalendar(data,active,chosen,offset,month,arrow){
 const cells=active.daily.map(d=>{
  const sessions=data.sessions.filter(s=>s.date===d.date),rows=rowsFor(data,d.date);
  const gym=rows.filter(r=>strength(r)&&recorded(r));
  const dots=[];
  if(sessions.some(s=>s.run))dots.push(['watch','Run']);
  if(sessions.some(s=>!s.run))dots.push(['other','Other activity']);
  if(gym.length)dots.push(['lift','Strength']);
  if(rows.some(r=>r.type!=='rest'&&!recorded(r)&&!r.activityId))dots.push(['plan','Plan']);
  return {...d,sessions,rows,dots,trained:!!(gym.length||sessions.length||rows.some(recorded))};
 });
 const {rows,sessions}=cells[chosen.day-1];
 const linked=new Set(rows.map(r=>r.activityId));
 const hasRest=rows.some(r=>r.type==='rest');
 const count=cells.filter(d=>d.trained).length;
 return `<section class="pr-calendar-panel" aria-labelledby="pr-calendar-title"><div class="pr-panel-head"><h2 id="pr-calendar-title">Training calendar</h2><span>${count} active ${count===1?'day':'days'}</span></div>
 <div class="hy-week-key">${legend('watch','Run')}${legend('lift','Strength')}${legend('other','Other')}${legend('plan','Plan')}</div>
 <div class="pr-weekdays" aria-hidden="true">${[...'MTWTFSS'].map(d=>`<span>${d}</span>`).join('')}</div>
 <div class="pr-calendar" role="group" aria-label="Training dates for ${month}" aria-describedby="pr-calendar-help">${'<span></span>'.repeat(offset)}${cells.map(d=>`<button data-progress-day="${d.date}" tabindex="${chosen.date===d.date?0:-1}" aria-pressed="${chosen.date===d.date}" aria-label="${date(d.date)}, ${d.dots.map(dot=>dot[1]).join(', ')||'No records'}" ${d.day>active.through?'disabled':''} class="${d.trained?'has-session':''}"><span>${d.day}</span><span class="hy-marks" aria-hidden="true">${d.dots.map(([tag])=>`<i class="hy-dot hy-${tag}"></i>`).join('')}</span></button>`).join('')}</div>
 <p id="pr-calendar-help" class="sr-only">Arrow keys move one day or week. Home selects the first day. End selects the last available day.</p>
 <div id="pr-day-sessions" class="pr-day-sessions" aria-live="polite"><h3>${date(chosen.date)}${hasRest?' · Recovery day':''}</h3>
 ${sessions.map(s=>`<a href="/app.html?activity=${encodeURIComponent(s.id)}"><span><strong>${esc(s.title)}</strong><small>${esc(s.source)}${linked.has(s.id)?' · Planned run match':''}</small></span><span>${s.distanceM>0?Number((s.distanceM/1000).toFixed(2))+' km':''}<small>${s.durationS?Math.round(s.durationS/60)+' min':''}</small></span>${arrow}</a>`).join('')}
 ${rows.filter(r=>r.type!=='rest').map(r=>`<a href="${workout(r)}"><span><strong>${esc(r.title)}</strong><small>${r.optional?'Optional · ':''}${labels[r.type]} plan · ${states[r.status]}</small></span><span>${describe(r)}</span>${arrow}</a>`).join('')}
 ${rows.length||sessions.length?'':'<p>No activity or workout logged for this day.</p>'}</div></section>`;
}
const categories=['Legs','Upper body','Core','Other'];
const category=g=>/leg|quad|glute|calf|calves|posterior|hip|ankle|thigh|hamstring/i.test(g)?0:
 /back|shoulder|arm|chest|delt|bicep|tricep/i.test(g)?1:/core|abs|trunk/i.test(g)?2:3;
const seriesUnit={external:'kg',assistance:'kg assist','per-hand':'kg each',bodyweight:'reps',time:'sec'};
function exercises(history){
 const groups=new Map();
 for(const row of history)for(const ex of row.exercises){
  for(const set of ex.sets){
   if(!set.checked)continue;
   const key=set.seconds!=null?'time':set.kind;
   const value=key==='time'?set.seconds:key==='bodyweight'?set.reps:set.kg;
   if(!seriesUnit[key]||!Number.isFinite(value))continue;
   const id=JSON.stringify([ex.id,key]);
   if(!groups.has(id))groups.set(id,{key,label:ex.name,unit:seriesUnit[key],sessions:new Map()});
   const {sessions}=groups.get(id);
   if(!sessions.has(row.id))sessions.set(row.id,{row,values:[]});
   sessions.get(row.id).values.push({value,reps:set.reps});
  }
 }
 return [...groups.values()].sort((a,b)=>b.sessions.size-a.sessions.size||a.label.localeCompare(b.label));
}
function trend(g){
 const points=[...g.sessions.values()].slice(-6).map(({row,values})=>{
  const best=values.toSorted((a,b)=>(g.key==='assistance'?a.value-b.value:b.value-a.value)||b.reps-a.reps)[0];
  return {row,...best};
 });
 const max=Math.max(...points.map(p=>p.value),1),last=points.at(-1);
 const what=g.key==='assistance'?'Lowest assistance':g.key==='time'?'Longest hold':g.key==='bodyweight'?'Most reps':'Heaviest checked set';
 const reps=p=>p.reps&&g.key!=='bodyweight'&&g.key!=='time'?' × '+p.reps:'';
 return `<div class="hy-latest"><strong>${last.value}</strong> ${g.unit}${reps(last)} <span>${date(last.row.date)}</span></div>
 <div class="hy-points">${points.map(p=>`<a href="${workout(p.row)}" aria-label="${date(p.row.date)}, ${p.value} ${g.unit}${reps(p)}. Open log"><b>${p.value}</b><span><svg width="100%" height="100%" viewBox="0 0 10 100" preserveAspectRatio="none" aria-hidden="true"><rect x="0" width="10" y="${100-p.value/max*100}" height="${p.value/max*100}"/></svg></span><small>${date(p.row.date)}</small></a>`).join('')}</div>
 <p class="pr-note">${what} per session · ${g.unit}. ${points.length===1?'One result so far. The next comparable log will appear beside it.':'Choose a date to open the workout.'}</p>`;
}
export function renderStrength(root,data,selection){
 const h=data.hybrid,host=root.querySelector('#gym-history');
 if(!host||!h)return;
 const history=h.history,groups=exercises(history);
 const weeks=[-21,-14,-7,0].map(delta=>{
  const start=shiftDay(h.weekStart,delta),end=shiftDay(start,6);
  const logs=history.filter(r=>r.date>=start&&r.date<=end);
  const sets=[0,0,0,0];
  for(const row of logs)for(const e of row.exercises)sets[category(e.group)]+=e.sets.filter(s=>s.checked).length;
  return {start,end,logs,sets,total:sets.reduce((n,v)=>n+v,0)};
 });
 const max=Math.max(...weeks.map(w=>w.total),1);
 const queued=history.some(r=>r.status==='queued');
 const reviewed=history.filter(r=>r.status==='reviewed').length;
 const missing=h.rows.filter(r=>strength(r)&&r.date>=weeks[0].start&&r.date<data.anchor&&r.status==='unlogged'&&!r.optional).length;
 const empty=!history.length;
 host.innerHTML=`<div class="hy-volume"><div class="pr-panel-head"><h2>Strength balance</h2><span>Last four weeks</span></div>
 <div class="hy-week-key">${categories.map((name,i)=>weeks.some(w=>w.sets[i])||i<3?legend('g'+i,name):'').join('')}</div>
 <div class="hy-bars" role="group" aria-label="Checked sets by week">${weeks.map((w,i)=>`<button data-balance="${i}" aria-label="Week of ${date(w.start)}, ${w.total?w.total+' checked sets':'no checked sets'}"><span>${i===3?'This week':date(w.start)}</span>
 <svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">${w.sets.map((n,j)=>`<rect class="hy-g${j}" x="${w.sets.slice(0,j).reduce((a,b)=>a+b,0)/max*100}" y="0" width="${n/max*100}" height="10"/>`).join('')}</svg><b>${w.total||'—'}</b></button>`).join('')}</div>
 <p class="hy-caption" aria-live="polite"></p>
 ${missing?`<p class="pr-note">${missing} scheduled ${missing===1?'lift has':'lifts have'} no log. Only checked sets count.</p>`:''}</div>
 <div class="hy-movement"><div class="pr-panel-head"><h2>Lift history</h2><span>${data.window==='all'?'All history':'90 days'}</span></div>
 ${groups.length?`<label class="hy-choose"><span class="sr-only">Movement and measurement</span><select id="hy-move">${groups.map((g,i)=>`<option value="${i}">${esc(g.label)} · ${g.unit}</option>`).join('')}</select></label><div class="hy-trend" aria-live="polite"></div>`:
 `<p class="pr-note">${empty?'Your first checked sets will appear here.':'Check a set with a clear load, bodyweight reps or hold time to start a trend.'}</p><a class="text-button" href="/training?view=workouts">Open Workouts ↗</a>`}</div>
 ${empty?'':`<details class="hy-source"><summary>${queued?'Reviewing set notation in the background…':'How your sets are counted'}</summary><p class="pr-note">Workouts supplies the sets. Each counts once under its primary muscle group. ${reviewed} of ${history.length} logs have AI-reviewed notation. Other entries use saved rule-based readings. Unclear weights stay out of load comparisons. Garmin recordings appear separately on the calendar.</p></details>`}`;
 const choose=i=>{
  selection.week=i;
  host.querySelectorAll('[data-balance]').forEach((b,k)=>b.setAttribute('aria-pressed',String(i===k)));
  const w=weeks[i];
  host.querySelector('.hy-caption').textContent=w.total?w.total+' checked sets · '+w.sets.map((n,j)=>n?n+' '+categories[j].toLowerCase():'').filter(Boolean).join(', '):'No checked sets for the week of '+date(w.start)+'.';
 };
 host.querySelectorAll('[data-balance]').forEach((b,i)=>b.onclick=()=>choose(i));
 const latest=weeks.findLastIndex(w=>w.total);
 choose(selection.week??(latest<0?3:latest));
 const select=host.querySelector('select');
 if(select){
  select.selectedIndex=Math.max(0,groups.findIndex(g=>g.label+g.key===selection.exercise));
  const change=()=>{
   const g=groups[select.selectedIndex];
   selection.exercise=g.label+g.key;
   host.querySelector('.hy-trend').innerHTML=trend(g);
  };
  select.onchange=change;change();
 }
}
