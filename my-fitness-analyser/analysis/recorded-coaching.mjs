import {COACH_SCHEMA,discomfortVerdict,signalDirection,validateCoaching} from './coaching-contract.mjs';

export const RECORDED_COACH='recorded-training';

export function recordedTrainingReport(pack){
 const facts=new Map(pack.content.facts.map(fact=>[fact.id,fact.value]));
 const recent=pack.content.sessions[0]?.ref;
 const distance=`${recent}.distanceM`;
 const pace=`${recent}.paceSPerKm`;
 const comparison=`comparison.${recent}`;
 const comparisonId=`${comparison}.paceChange`;
 const difference=`${comparison}.paceDifference`;
 const opening=`${recent}.openingSplit`,closing=`${recent}.closingSplit`,change=`${recent}.splitChange`;
 const findings=[];
 const signal=factId=>({factId,direction:signalDirection(factId,facts.get(factId))});
 let verdict=discomfortVerdict(pack);
 if(!verdict&&facts.has(comparisonId)&&facts.has(difference)&&Math.abs(facts.get(comparisonId))>=1){
  const direction=signal(comparisonId).direction;
  verdict={
   text:'Repeat the effort before changing the pace.',
   explanation:`Your last comparable run was ${direction} by {${difference}} against the median of {${comparison}.count} similar runs. A repeat at conversational effort gives you a better read on whether that difference holds.`,
   nextAction:'Repeat a familiar route at conversational effort and record how it felt so the next comparison has effort context.',
   factIds:[comparisonId,difference,`${comparison}.count`],signal:signal(comparisonId)
  };
 }
 if(!verdict&&facts.has(opening)&&facts.has(closing)&&facts.get(change)>0&&
    Math.round(facts.get(opening))<Math.round(facts.get(closing))){
  verdict={
   text:'Make the opening kilometre feel easier.',
   explanation:`You opened at {${opening}} and closed at {${closing}}. The closing kilometre took longer than the opening one. An easier start on the same route is a useful way to see if you can finish more evenly.`,
   nextAction:'Keep the opening conversational. Check your breathing near the finish and see if you can hold the same effort without pressing.',
   factIds:[opening,closing,change],signal:signal(change)
  };
 }
 if(!verdict){
  const factId=facts.has(distance)?distance:'history.runs';
  verdict={
   text:facts.has(distance)?'Use a familiar run to set your effort baseline.':'Start with a run you can comfortably repeat.',
   explanation:facts.has(pace)&&facts.has(distance)?`Your latest run covered {${distance}} at {${pace}}. That gives you a reference for the route and pace. A repeat with a breathing check tells you how hard that pace feels.`:'A repeat session with comparable timing gives you a better reference for progress.',
   nextAction:'Start at a pace you can talk through. Check whether you can still speak in full sentences near the end, then log how it felt.',
   factIds:facts.has(pace)?[factId,pace]:[factId],signal:signal(factId)
  };
 }
 if(!facts.has('safety.affected')){
  if(facts.has('week.recent.distance')&&facts.has('week.previous.distance')){
   findings.push({kind:'consistency',headline:'Your running distance across the last two weeks.',
    explanation:'You logged {week.recent.distance} in the recent week and {week.previous.distance} in the preceding week.',
    assessment:'measured',factIds:['week.recent.distance','week.previous.distance'],signal:signal('week.recent.distance'),
    nextAction:'Use the recorded weeks as a baseline when choosing your next familiar distance.'});
  }
  if(verdict.signal.factId!==change&&facts.has(opening)&&facts.has(closing)&&facts.has(change)&&
    (facts.get(change)===0||Math.round(facts.get(opening))!==Math.round(facts.get(closing)))){
   const direction=signal(change).direction;
   findings.push({kind:'pacing',headline:direction==='steady'?'Your opening and closing splits matched.':`Your closing kilometre was ${direction} than your opening kilometre.`,
    explanation:`The opening full kilometre was {${opening}} and the closing full kilometre was {${closing}}.`,
    assessment:'measured',factIds:[opening,closing,change],signal:signal(change),
    nextAction:'On a similar route, check how your breathing changes between the opening and closing kilometres.'});
  }
  const effort=`${recent}.effort`;
  if(facts.has(effort)){
   findings.push({kind:'effort',headline:`You rated the latest run {${effort}} for effort.`,
    explanation:'Your check-in provides an effort reference alongside the watch measurements.',
    assessment:'measured',factIds:[effort],signal:signal(effort),nextAction:'Log effort again after a comparable session.'});
  }
 }
 return validateCoaching({schemaVersion:COACH_SCHEMA,evidenceHash:pack.hash,verdict,findings,charts:[]},pack);
}
