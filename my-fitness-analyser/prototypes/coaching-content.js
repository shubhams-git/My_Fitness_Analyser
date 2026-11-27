import { insightText,reportHasSupportedLimits } from './insight-format.js';
export const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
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
