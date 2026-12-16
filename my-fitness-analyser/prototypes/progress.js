import {renderStrength,trainingCalendar} from './hybrid-view.js';
import { recordedTime } from './training-format.js';
import {goalMarkup} from './goals-view.js';
import {progressZonesMarkup} from './zone-view.js';
import { mountBestHistory,effortDistance } from './best-history.js';
import { progressModel, BENCHMARKS, niceAxis } from './progress-model.js';
import { patternMarkup } from './progress-patterns.js';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const km=v=>new Intl.NumberFormat('en-AU',{maximumFractionDigits:2}).format(v/1000);
const time=v=>{const n=Math.round(v);return Math.floor(n/60)+':'+String(n%60).padStart(2,'0');};
const date=v=>new Date(v+'T12:00Z').toLocaleDateString('en-AU',{day:'numeric',month:'short',timeZone:'UTC'});
const month=v=>new Date(v+'-01T12:00Z').toLocaleDateString('en-AU',{month:'long',year:'numeric',timeZone:'UTC'});
const distance=effortDistance;
const detail=s=>'/app.html?activity='+encodeURIComponent(s.id);
const arrow='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14m-6-6 6 6-6 6"/></svg>';

function recentRunning(summary,window){
 const {periods,longest,pace}=summary,last=periods[1];
 const coverage=(metric,count,format)=>metric.value===null?'—':format(metric.value)+(metric.count<count?` <small>${metric.count}/${count} runs</small>`:'');
 const difference=pace?Math.round(Math.abs(pace.change)):0;
 return `<section class="pr-recent" aria-labelledby="pr-recent-title">
 <div class="pr-panel-head"><h2 id="pr-recent-title">Recent running</h2></div>
 ${last.recent.runs||last.previous.runs?`<div class="pr-recent-table" role="region" aria-label="Recorded running totals" tabindex="0"><table><caption class="sr-only">Recorded running in recent and preceding windows</caption>
 <thead><tr><th scope="col">Period</th><th scope="col">Runs</th><th scope="col">Distance</th><th scope="col">Time</th></tr></thead>
 <tbody>${periods.flatMap(({days,recent,previous})=>[[`Last ${days} days`,recent],[`Prior ${days} days`,previous]]).map(([label,p])=>`<tr><th scope="row">${label}</th><td>${p.runs}${p.runs?` <small>${p.days} ${p.days===1?'day':'days'}</small>`:''}</td><td>${coverage(p.distance,p.runs,m=>km(m)+' km')}</td><td>${coverage(p.duration,p.runs,recordedTime)}</td></tr>`).join('')}</tbody></table></div>
 <p class="pr-note">Recorded sessions only. A dash means no measurement.${last.recent.sources.screenshot?` The last 28 days include ${last.recent.sources.screenshot} imported ${last.recent.sources.screenshot===1?'summary':'summaries'}.`:''}</p>`:'<p class="pr-note">No runs in your record for the last 56 days.</p>'}
 ${longest?`<p><a href="${detail(longest)}">Longest recorded run${window==='90'?' in this view':''}: ${km(longest.distanceM)} km · ${date(longest.date)}</a>${longest.sourceKind==='screenshot'?' (imported summary)':''}</p>`:''}
 ${last.recent.longest&&last.previous.longest?`<p class="pr-note">Longest in the last 28 days: ${km(last.recent.longest.distanceM)} km vs ${km(last.previous.longest.distanceM)} km in the prior 28.</p>`:''}
 ${pace?`<details class="pr-values"><summary>${date(pace.date)}: ${difference?`${time(difference)} /km ${pace.change>0?'slower':'faster'}`:'same pace to the nearest second'} vs similar runs</summary><p><a href="${detail(pace)}">View run</a> · ${time(pace.pace)} /km vs ${time(pace.baseline)} /km (median of ${pace.earlierIds.length} earlier runs).</p><p>Same source, run type and timing basis; distances within 20%. Effort and conditions may differ, so pace alone cannot establish a fitness change.</p></details>`:'<p class="pr-note">A pace comparison needs an outdoor run with at least two earlier runs of similar distance and timing.</p>'}
 </section>`;
}

export function mountProgress(root,data){
 const selection={};
 const pref=new URLSearchParams(location.search);let zoneKind=pref.get('zone')==='pace'?'pace':'heart';
 let sport=['run','walk','all'].includes(pref.get('sport'))?pref.get('sport'):'run',model=progressModel(data.sessions,data.anchor,sport),selected=pref.get('month')||model.monthly.at(-1).key,metric=pref.get('measure')==='time'?'durationS':'distanceM',day=pref.get('day'),benchmark=BENCHMARKS.includes(Number(pref.get('benchmark')))?Number(pref.get('benchmark')):1000;
 function render(){
  const chartMetric=sport==='all'?'durationS':metric;
  model=progressModel(data.sessions,data.anchor,sport,[...(data.hybrid?.rows??[]),...data.sessions]);
  const active=model.monthly.find(m=>m.key===selected)||model.monthly.at(-1);selected=active.key;
  const index=model.monthly.indexOf(active),previous=model.monthly[index-1];
  // Compare only the immediately preceding calendar month, not the last month
  // containing imports. An empty month is missing evidence, not a recovery week.
  const previousKey=new Date(Date.UTC(Number(selected.slice(0,4)),Number(selected.slice(5))-2,1)).toISOString().slice(0,7);
  const coverageKey=chartMetric==='distanceM'?'distanceCount':'durationCount';
  const compare=previous?.key===previousKey&&previous.daily.at(-1)[coverageKey]?previous:null;
  const chosen=active.daily.find(d=>d.date===day&&d.day<=active.through)||active.daily[Math.min(active.through,active.days)-1];day=chosen.date;
  const state=new URLSearchParams(location.search);state.set('zone',zoneKind);state.set('month',selected);state.set('day',day);state.set('sport',sport);state.set('measure',metric==='durationS'?'time':'distance');state.set('benchmark',String(benchmark));history.replaceState(history.state,'',location.pathname+'?'+state+location.hash);
  const rawMaximum=Math.max(1,...active.daily.slice(0,active.through).map(d=>d[chartMetric]),...(compare?.daily.map(d=>d[chartMetric])||[]));
  const divisor=chartMetric==='distanceM'?1000:60,axis=niceAxis(rawMaximum/divisor),max=axis.max*divisor;
  const unit=chartMetric==='distanceM'?'km':'min',value=v=>chartMetric==='distanceM'?km(v):Math.round(v/60).toString();
  const width=innerWidth<=600?400:600,left=45,right=width-20,top=18,bottom=215,x=d=>left+(d-1)/30*(right-left),y=v=>bottom-v/max*(bottom-top);
  // Daily cumulative totals are a staircase: a curve would invent distance
  // between training days. Rounded joins soften the geometry without distortion.
  const path=rows=>rows.map((d,i)=>`${i?'H'+x(d.day).toFixed(2)+'V':'M'+x(d.day).toFixed(2)+','}${y(d[chartMetric]).toFixed(2)}`).join(' ');
  const currentRows=active.daily.slice(0,active.through),trace=currentRows.at(-1)[coverageKey]?path(currentRows):'',comparison=compare?path(compare.daily):'';
  const baselineDay=compare?.daily[Math.min(chosen.day,compare.days)-1];
  const selectedMetric=chosen[coverageKey]?chosen[chartMetric]:null,baseline=baselineDay?.[coverageKey]?baselineDay[chartMetric]:undefined;
  const offset=(new Date(selected+'-01T12:00Z').getUTCDay()+6)%7;
  const effort=model.efforts.find(e=>e.distanceM===benchmark),available=model.efforts.filter(e=>e.results.length);
  const fastest=available.map(e=>({distance:e.distanceM,...e.results[0]}));
  const pMin=fastest.length?Math.floor((Math.min(...fastest.map(e=>e.paceSPerKm))-15)/30)*30:0,pMax=fastest.length?Math.ceil((Math.max(...fastest.map(e=>e.paceSPerKm))+15)/30)*30:1;
  const px=d=>50+(Math.log(d)-Math.log(400))/(Math.log(Math.max(5000,...fastest.map(e=>e.distance)))-Math.log(400))*(width-100),py=p=>28+(p-pMin)/(pMax-pMin)*120;
  const goals=[['weekly','weekly-distance'],['time','run-time']].filter(([key])=>data.goals?.[key]?.status&&data.goals[key].status!=='unset');
  root.innerHTML=`<nav class="pr-jumps" aria-label="Progress sections">${data.hybrid?'<a href="#gym-history">Strength</a>':''}<a href="#monthly-progress">Calendar</a>${sport==='run'?'<a href="#pr-recent-title">Running</a>':''}${sport!=='walk'?'<a href="#pr-effort-title">Best efforts</a>':''}</nav>${data.hybrid?'<section id="gym-history" class="hy-strength" aria-label="Strength training"></section>':''}<div class="pr-workspace" id="monthly-progress"><section class="pr-month" aria-labelledby="pr-month-title"><div class="pr-panel-head"><h2 id="pr-month-title">${chartMetric==='distanceM'?'Monthly distance':'Monthly recorded time'}</h2></div><div class="pr-month-tools"><label>Activity type<select id="progress-sport">${[['run','Running'],['walk','Walking'],['all','All activities']].map(([key,label])=>`<option value="${key}" ${sport===key?'selected':''}>${label}</option>`).join('')}</select></label><label>Month<select id="progress-month">${model.monthly.toReversed().map(m=>`<option value="${m.key}" ${selected===m.key?'selected':''}>${month(m.key)}</option>`).join('')}</select></label></div>
  <div class="pr-readout"><div><strong id="pr-value">${selectedMetric===null?'—':value(selectedMetric)}</strong><span id="pr-unit">${selectedMetric===null?'':unit}</span></div><p id="pr-context">${selectedMetric===null?'No recorded '+(chartMetric==='distanceM'?'distance':'time')+' through ':'Through '}${date(chosen.date)}${baseline!==undefined?' · '+value(baseline)+' '+unit+' in '+month(compare.key).split(' ')[0]+' by day '+Math.min(chosen.day,compare.days):''}</p></div>
  ${sport==='all'?'':`<div class="pr-controls" role="group" aria-label="Monthly measurement"><button data-progress-metric="distanceM" aria-pressed="${chartMetric==='distanceM'}">Distance</button><button data-progress-metric="durationS" aria-pressed="${metric==='durationS'}">Recorded time</button></div>`}
  <svg class="pr-cumulative" viewBox="0 0 ${width} 260" role="img" aria-labelledby="pr-chart-title pr-chart-desc"><title id="pr-chart-title">Cumulative ${chartMetric==='distanceM'?'distance':'recorded time'} for ${month(selected)}</title><desc id="pr-chart-desc">${currentRows.at(-1)[coverageKey]?value(currentRows.at(-1)[chartMetric])+' '+unit:'No recorded measurement'} from ${sport==='all'?'activities':sport==='run'?'runs':'walks'}. ${compare?'Dashed line: '+month(compare.key)+'.':'No preceding month available for comparison.'} Use the calendar or daily values below to inspect exact values.</desc><defs><linearGradient id="pr-area" x1="0" y1="0" x2="0" y2="1"><stop stop-color="var(--color-accent)" stop-opacity=".15"/><stop offset="1" stop-color="var(--color-accent)" stop-opacity="0"/></linearGradient></defs>${axis.ticks.map(t=>`<path class="pr-grid" d="M${left} ${y(t*divisor)}H${right}"/><text x="2" y="${y(t*divisor)+4}">${value(t*divisor)}</text>`).join('')}${comparison?`<path class="pr-comparison" d="${comparison}"/>`:''}${trace?`<path class="pr-area" d="${trace} V${bottom}H${left}Z"/><path class="pr-line" d="${trace}"/>`:''}<g id="pr-cursor"><path d="M${x(chosen.day)} ${top}V${bottom}"/>${selectedMetric===null?'':`<circle cx="${x(chosen.day)}" cy="${y(selectedMetric)}" r="5"/>`}</g>${[1,8,15,22,active.days].map(d=>`<text x="${x(d)}" y="246" text-anchor="middle">${d}</text>`).join('')}</svg>
  <div class="pr-legend"><span><i></i>${month(selected)}</span>${compare?`<span><i class="pr-dashed"></i>${month(compare.key)}</span>`:''}</div><p class="pr-note">Select a day to see the sessions behind the total.</p>
  <details class="pr-values"><summary>Daily values and calculation</summary><p>Calendar-day cumulative totals, summed from canonical activities in the selected history window. ${data.window==='90'?'The earliest month may be partial because this view covers 90 days.':''} No smoothing or fitness inference.</p><div class="pr-table-scroll"><table><caption>Daily cumulative totals for ${month(selected)}</caption><thead><tr><th scope="col">Date</th>${sport==='all'?'':'<th scope="col">Distance</th>'}<th scope="col">Recorded time</th></tr></thead><tbody>${currentRows.map(d=>`<tr><th scope="row">${date(d.date)}</th>${sport==='all'?'':`<td>${d.distanceCount?km(d.distanceM)+' km':'—'}</td>`}<td>${d.durationCount?time(d.durationS):'—'}</td></tr>`).join('')}</tbody></table></div></details></section>
  ${trainingCalendar(data,active,chosen,offset,month(selected),arrow)}</div>
  ${sport==='run'?recentRunning(data.summary,data.window):''}
  ${data.cloud&&sport==='run'&&goals.length?`<div class="goal-pair">${goals.map(([key,kind])=>goalMarkup(data.goals[key],kind)).join('')}</div>`:''}
  ${sport!=='walk'?`<section id="personal-zones" class="zn-progress" aria-label="Personal running zones"><p class="pr-note">${month(selected)} · Running</p>${progressZonesMarkup(model.sessions.filter(s=>s.date.startsWith(selected)),zoneKind,{versions:data.zoneVersions||[],through:currentRows.at(-1).date})}</section>`:''}
  ${sport!=='walk'?`<section class="pr-efforts" aria-labelledby="pr-effort-title"><div class="pr-panel-head"><div><h2 id="pr-effort-title">Best recorded efforts</h2><p class="pr-note">Your fastest segments at each distance.</p></div><span>${model.sessions.filter(s=>s.bestEfforts?.length).length} eligible GPS ${model.sessions.filter(s=>s.bestEfforts?.length).length===1?'run':'runs'}</span></div><label class="pr-benchmark bh-distance">Distance<select id="progress-benchmark">${model.efforts.map(e=>`<option value="${e.distanceM}" ${benchmark===e.distanceM?'selected':''}>${distance(e.distanceM)}${!e.results.length?' · no eligible data':''}</option>`).join('')}</select></label><div id="best-effort-history"></div><details class="pr-values bh-distance-curve"><summary>Compare benchmark distances</summary>${fastest.length?`<svg viewBox="0 0 ${width} 195" class="pr-effort-curve" role="img" aria-label="Fastest recorded pace by benchmark distance; faster is higher">${[pMin,(pMin+pMax)/2,pMax].map(v=>`<path class="pr-grid" d="M45 ${py(v)}H${width-35}"/><text x="0" y="${py(v)+4}">${time(v)}</text>`).join('')}<path class="pr-effort-line" d="${fastest.map(e=>`L${px(e.distance)},${py(e.paceSPerKm)}`).join(' ').replace('L','M')}"/>${fastest.map(e=>`<circle cx="${px(e.distance)}" cy="${py(e.paceSPerKm)}" r="5"/>${[400,1000,5000,fastest.at(-1).distance].includes(e.distance)?`<text x="${px(e.distance)}" y="183" text-anchor="middle">${distance(e.distance)}</text>`:''}`).join('')}</svg><p class="pr-note">Pace /km · faster is higher</p>`:'<p>No eligible GPS efforts yet.</p>'}</details><details class="pr-values"><summary>How best efforts are calculated</summary><p>These are best efforts within your saved recordings. Elapsed time includes stops. The curve uses a logarithmic distance axis; connecting lines are visual guides. Searches both start- and end-aligned sample boundaries, interpolating elapsed time at exact benchmark distances. Includes stationary time within each window. Missing positions during the run, distance resets, non-increasing timestamps, gaps over 15 seconds and speeds above 12 m/s split the usable recording. A brief opening GPS acquisition of at most 15 seconds and 50 metres retains the watch’s recorded distance/time; no location is invented. One best effort per activity and distance. This conservative method can omit legitimate efforts around recording gaps.</p></details></section>`:''}${sport!=='walk'?patternMarkup(data,model):''}`;
  renderStrength(root,data,selection);
  root.querySelectorAll('[data-progress-zone]').forEach(b=>b.addEventListener('click',()=>{zoneKind=b.dataset.progressZone;render();root.querySelector(`[data-progress-zone="${zoneKind}"]`).focus({preventScroll:true});}));
  if(sport!=='walk')mountBestHistory(root.querySelector('#best-effort-history'),effort);
  root.querySelector('#progress-sport').addEventListener('change',event=>{sport=event.target.value;day=null;render();root.querySelector('#progress-sport').focus({preventScroll:true});});
  root.querySelector('#progress-month').addEventListener('change',e=>{selected=e.target.value;day=null;render();root.querySelector('#progress-month').focus({preventScroll:true});});
  root.querySelectorAll('[data-progress-metric]').forEach(b=>b.addEventListener('click',()=>{metric=b.dataset.progressMetric;render();root.querySelector(`[data-progress-metric="${metric}"]`).focus({preventScroll:true});}));
  root.querySelectorAll('[data-progress-day]').forEach(b=>b.addEventListener('click',()=>{day=b.dataset.progressDay;render();root.querySelector(`[data-progress-day="${day}"]`).focus({preventScroll:true});}));
  root.querySelector('.pr-calendar').addEventListener('keydown',e=>{const n=Number(day.slice(8)),next={ArrowLeft:n-1,ArrowRight:n+1,ArrowUp:n-7,ArrowDown:n+7,Home:1,End:active.through}[e.key];if(next!==undefined){e.preventDefault();day=active.daily[Math.max(0,Math.min(active.through-1,next-1))].date;render();root.querySelector(`[data-progress-day="${day}"]`).focus({preventScroll:true});}});
  root.querySelector('#progress-benchmark')?.addEventListener('change',e=>{benchmark=Number(e.target.value);render();root.querySelector('#progress-benchmark').focus({preventScroll:true});});
 }
 const breakpoint=matchMedia('(max-width:600px)');const adapt=()=>{if(root.isConnected)render();else breakpoint.removeEventListener('change',adapt);};breakpoint.addEventListener('change',adapt);
 render();
 return ()=>breakpoint.removeEventListener('change',adapt);
}
