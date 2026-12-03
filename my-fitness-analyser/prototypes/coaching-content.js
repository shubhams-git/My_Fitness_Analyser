import { RUN_INTENTS } from './activity-kind.js';
import { insightText,reportHasSupportedLimits } from './insight-format.js';
export const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function formatDuration(value,id){
 const sign=value<0?'-':'';
 const seconds=Math.round(Math.abs(value));
 if(Math.abs(value)>=3600||id?.includes('sleep')){
  const minutes=Math.round(Math.abs(value)/60),hours=Math.floor(minutes/60);
  return sign+(hours?hours+'h '+String(minutes%60).padStart(2,'0')+'m':minutes+'m');
 }
 return sign+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
}
export function formatFact(f){const v=f?.value;if(!Number.isFinite(v))return 'Unavailable';if(f.unit==='zone')return 'Zone '+Math.round(v);if(f.unit==='days')return v+' '+(v===1?'day':'days');if(f.unit==='%')return new Intl.NumberFormat('en-AU',{maximumFractionDigits:1}).format(v)+'%';if(f.unit==='s/km'){const n=Math.round(Math.abs(v));return (v<0?'−':'')+Math.floor(n/60)+':'+String(n%60).padStart(2,'0')+' /km';}if(f.unit==='m')return new Intl.NumberFormat('en-AU',{maximumFractionDigits:2}).format(v/1000)+' km';if(f.unit==='s')return formatDuration(v,f.id);return new Intl.NumberFormat('en-AU',{maximumFractionDigits:1}).format(v)+(f.unit==='count'?'':f.unit==='bpm'?' bpm':f.unit==='spm'?' spm':f.unit==='/10'?' /10':' '+f.unit);}
const chartLabels={pace:'Pace comparison',distance:'Distance comparison',heart_rate:'Heart-rate comparison'};
const chartFacts={pace:'paceSPerKm',distance:'distanceM',heart_rate:'hrBpm'};

export function coachingContent(review){
 if(!review||review.stale||!reportHasSupportedLimits(review.report,review.evidence.facts))return '';
 const {verdict,findings,charts,worthKnowing,insight}=review.report;
 const enrichment=review.enrichment;
 const facts=new Map(review.evidence.facts.map(f=>[f.id,f]));
 const absoluteChanges=/^openrouter-decision-v[123]$/.test(review.report.schemaVersion);
 const prose=text=>esc(insightText(text,review.evidence.facts,
  fact=>formatFact(absoluteChanges&&/Change(?:Percent)?$/.test(fact.id)?{...fact,value:Math.abs(fact.value)}:fact)));
 const weekly=['current','target','remaining','daysLeft','easyZ2Distance','moderateHardDistance','nonRunMovement'].map(key=>facts.get('goal.weekly.'+key));
 const [current,target,remaining,days,easy,harder,walk]=weekly;
 const goal=current&&target&&remaining&&days?`<section class="ai-next" aria-label="Weekly distance goal">
  <h4>Weekly distance goal</h4><p>${esc(formatFact(current))} of ${esc(formatFact(target))}</p>
  <progress aria-label="Weekly distance progress" max="${target.value}" value="${Math.min(current.value,target.value)}"></progress>
  <p>${esc(formatFact(remaining))} remaining · ${days.value===0?'Week ends today':esc(formatFact(days))+' left'}
  </p>
  ${easy?`<p>${esc(formatFact(easy))} Zone 2 base distance</p>`:''}
  ${harder?`<p>${esc(formatFact(harder))} moderate or hard run distance</p>`:''}
  ${walk?`<p>${esc(formatFact(walk))} separately recorded walking</p>`:''}</section>`:'';
 const proof=(ids,heading)=>{
  const measurements=ids.map(id=>facts.get(id)).filter(Boolean);
  const refs=[...new Set(measurements.flatMap(f=>f.sessionIds||[]))].filter(ref=>review.mapping[ref]);
  return `<details class="ai-evidence"><summary aria-label="Supporting evidence for ${prose(heading)}">Supporting evidence</summary>
   <dl class="ai-proof">${measurements.map(f=>`<div><dt>${esc(f.label)}</dt><dd>${esc(formatFact(absoluteChanges&&/Change(?:Percent)?$/.test(f.id)?{...f,value:Math.abs(f.value)}:f))}</dd></div>`).join('')}</dl>
   ${refs.length?`<div class="ai-source-links">${refs.map((ref,i)=>`<a href="/app.html?activity=${encodeURIComponent(review.mapping[ref])}">View cited session ${i+1}</a>`).join('')}</div>`:''}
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
 return `${goal}<div class="ai-verdict">
   <h3 tabindex="-1">${prose(verdict.text)}</h3><p class="ai-explanation">${prose(verdict.explanation)}</p>
  </div>
  <div class="ai-next">
   <h4><svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" d="M5 17 17 5M7 5h10v10"/></svg>For your next run</h4>
   <p>${prose(verdict.nextAction)}</p>
   ${verdict.cue?`<p><strong>Decision cue</strong> ${prose(verdict.cue)}</p>`: ''}
  </div>
  ${insight?`<section class="ai-knowledge" aria-label="Worth knowing"><h4>Worth knowing</h4><h5>${prose(insight.title)}</h5><p>${prose(insight.body)}</p>${proof(insight.factIds,insight.title)}</section>`:worthKnowing?`<div class="ai-knowledge"><h4>Worth knowing</h4><p>${esc(worthKnowing)}</p></div>`:''}
  ${proof(verdict.evidenceFactIds??verdict.factIds,verdict.text)}
  ${findings.length?`<details class="ai-analysis ai-evidence"${review.model?' open':''}>
   <summary>Training findings</summary>
   ${findings.map(f=>`<article><h4>${prose(f.headline)} ${f.tag?`<span class="ai-finding-tag" data-tag="${esc(f.tag)}">${esc(f.tag)}</span>`:''}</h4>
    <p>${prose(f.explanation)}</p>${f.nextAction?`<p class="ai-action-line">${prose(f.nextAction)}</p>`:''}
    ${proof(f.factIds,f.headline)}</article>`).join('')}
  </details>`:''}
  ${charts.map(comparison).join('')}
  ${enrichment?`<div class="ai-knowledge"><h4>Additional context</h4><p>${prose(enrichment.explanation)}</p><p>${prose(enrichment.nextCheck)}</p>${proof(enrichment.factIds,'Additional context')}<p>${esc(enrichment.worthKnowing)}</p></div>`:''}
  <p class="ai-fine ai-credit">Updated ${esc(new Date(review.generatedAt).toLocaleDateString('en-AU',{day:'numeric',month:'short',year:'numeric'}))} · ${review.model?(review.attempt?.gateway?'Ergo coaching':'OpenRouter coaching'):'Run record'}</p>`;
}

const eventDate = new Intl.DateTimeFormat('en-AU',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
export const heartRateSources = {wrist:'Wrist','chest strap':'Chest strap',mixed:'Mixed'};

export function coachingContext(review, settings={}){
 const {event,hrSource}=settings;
 const eventSummary=event&&Number.isFinite(Date.parse(event.date))
  ? [eventDate.format(new Date(event.date)),formatFact({unit:'m',value:event.distanceM})].join(' · ')
  : null;
 const mapping=review?.mapping??{};
 const facts=new Map((review?.evidence?.facts??[]).map(f=>[f.id,f]));
 const runs=(review?.evidence?.sessions??[]).filter(s=>s.kind==='run'&&mapping[s.ref]).slice(0,10);
 const intentRows=runs.map(({ref,daysAgo,intent})=>{
  const distance=facts.get(ref+'.distanceM');
  const when=daysAgo===0?'Today':daysAgo===1?'Yesterday':Number.isFinite(daysAgo)?daysAgo+' days ago':'Recent run';
  const label=when+(distance?' · '+formatFact(distance):'');
  const selected=Object.hasOwn(RUN_INTENTS,intent)?RUN_INTENTS[intent]:null;
  return `<li class="ai-context-row"><div><strong>${esc(label)}</strong><span>${esc(selected??'Intent not set')}</span></div>
   <a href="/app.html?activity=${encodeURIComponent(mapping[ref])}&amp;edit=1#run-intent" aria-label="${selected?'Edit':'Add'} intent in the check-in for ${esc(label)}">${selected?'Edit intent':'Add intent'}</a></li>`;
 }).join('');
 return `<details class="ai-evidence ai-context"><summary>Coaching inputs</summary>
  <ul><li class="ai-context-row"><div><strong>Upcoming event</strong>${eventSummary?`${event.name?`<span>${esc(event.name)}</span>`:''}<span>${esc(eventSummary)}</span>`:'<span>No event set</span>'}</div>
   <a href="/account#upcoming-event">${event?'Edit event':'Add event'}</a></li>
  <li class="ai-context-row"><div><strong>Heart-rate source</strong><span>${esc(Object.hasOwn(heartRateSources,hrSource)?heartRateSources[hrSource]:'Unknown')}</span></div>
   <a href="/account#heart-rate-source">${hrSource?'Edit source':'Set source'}</a></li></ul>
  ${runs.length?`<h4>Recent run intent</h4><ul>${intentRows}</ul>`:''}
 </details>`;
}
