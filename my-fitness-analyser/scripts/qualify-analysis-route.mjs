import { analysisJobRequest, trainingJobEvidence } from '../cloud/analysis-refresh.mjs';
import { analysisRoutes, attemptAnalysisRoute, configuredAnalysisRoutes } from '../cloud/analysis-routing.mjs';
import { journalInsight, recentJournalFindings } from '../analysis/journal-insight.mjs';
import { weightEvidence } from '../analysis/weight-evidence.mjs';
import { coachingEvidence } from '../analysis/coaching-evidence.mjs';
import { syntheticCoachingFixture } from './synthetic-coaching.mjs';
import { liftAnalysisRequest } from '../api/lift-worker.mjs';

const [kind,route,send,repeat]=process.argv.slice(2);
if (!['training','weight','lift'].includes(kind)||!Object.hasOwn(analysisRoutes,route)||send!=='--send'){
  throw new Error('Choose training, weight or lift, a route ID, and --send. Only generated records are used.');
}
const anchor='2026-12-20';
const event={date:'2026-12-27',distanceM:10000};
const scenario=(name,runLimit,recoveryEvery,goal=false,includeRecovery=true,eventGoal=false)=>({name,runLimit,recoveryEvery,goal,includeRecovery,eventGoal});
const trainingCases=[scenario('single-run',1,4),scenario('two-runs',2,2),scenario('no-recovery',5,1,false,false),
  scenario('sparse-recovery',8,5),scenario('recent-distance',5,1),scenario('longer-history',16,1),
  scenario('weekly-goal',10,1,true),scenario('short-history-goal',3,4,true),
  scenario('upcoming-event',10,1,false,true,true),scenario('event-thin-history',2,3,false,false,true)].map(test=>{
  const data=syntheticCoachingFixture({anchor,runLimit:test.runLimit,recoveryEvery:test.recoveryEvery});
  if(test.eventGoal)data.coachingPreferences={event};
  const goalVersions=test.goal?[{kind:'weekly-distance',effectiveFrom:'2026-12-14',revision:1,target:16000}]:[];
  const pack=coachingEvidence(data,{anchor,decisionEvidence:true,wholeTraining:true,includeRecovery:test.includeRecovery,goalVersions});
  return {name:test.name,evidence:trainingJobEvidence(pack.content,pack.mapping)};
});
const weightCases=['steady','rise','fall','reversal','unusual-high','unusual-low','gaps','countertrend','sparse','variable'].map((name,index)=>{
  const length={sparse:7,reversal:56}[name]??28;
  const points=Array.from({length},(_,i)=>{
    const daysAgo=(name==='gaps'||name==='sparse'?3:1)*(length-1-i);
    const trend=name==='reversal'?(i<28?i*0.09:27*0.09-(i-27)*0.09):i*[0,0.06,-0.06,0,0,0,0.02,-0.05,0,0][index];
    const delta=[4,5].includes(index)&&i===27?(index===4?1.2:-1.2):name==='countertrend'&&i>24?0.75:0;
    return {date:new Date(Date.parse(anchor)-daysAgo*86400000).toISOString().slice(0,10),
      kg:72+trend+delta+Math.sin(i)*(name==='variable'?0.55:0.14),readings:1};
  });
  const {facts,observations}=journalInsight(weightEvidence({points,anchor}));
  return {name,evidence:{facts,observations}};
});
const liftCases=['2 x 10 db','12.5 x 2 db','2 x 14.5 dumbbells','14 x 2 each hand','2 x 16 per hand','18 x 2 dumbbells',
  '2 x 20 kg db','2 x 12.5 db each','15.5 x 2 kg each','2 x 16.5 kg dumbbells'].map((load,index)=>{
    const value={exercises:[{sets:[{kind:'unknown',kg:null,reps:8,seconds:null,checked:true}]}]};
    const input=[{load,movement:0,equipment:'dumbbell',checked:true}];
    const expected=load.match(/[0-9]+(?:\.[0-9]+)?/g).map(Number).find(n=>n!==2);
    return {name:`explicit-per-hand-${index+1}`,value,input,expected};
  });
if(!configuredAnalysisRoutes(kind,[route],process.env).includes(route))throw new Error('The chosen route lacks an eligible credential configuration.');

// Keep the conservative total exposure below both the observed free credit
// balance and this synthetic run's ceiling. Calls are deliberately sequential.
let reserved=0,hold=0,valid=0,attempted=0;
const reserve=async (_id,available,maximum)=>{
  if(route!=='ergo')return true;
  if(!Number.isFinite(maximum)||reserved+maximum>Math.min(available,0.40))return false;
  hold=maximum;reserved+=hold;
  return true;
};
const cases={training:trainingCases,weight:weightCases,lift:liftCases}[kind];
const repeatCase=kind==='weight'&&repeat==='--repeat'?weightCases.find(test=>test.name==='reversal'):null;
if(repeatCase)cases.push(...[2,3,4].map(index=>({...repeatCase,name:'reversal-refresh-'+index})));
let recentFindings=[];
for (const {name,evidence,value,input,expected} of cases){
  hold=0;
  const revisiting=name.startsWith('reversal-refresh-');
  const job=kind==='lift'?liftAnalysisRequest(value,input):analysisJobRequest(kind,revisiting?{...evidence,recentFindings}:evidence);
  const result=await attemptAnalysisRoute(route,{...job,reserve,signal:AbortSignal.timeout(57000)});
  if(hold&&Number.isFinite(result.trace.creditCostUsd))reserved+=result.trace.creditCostUsd-hold;
  attempted++;
  const set=result.value?.exercises?.[0]?.sets?.[0];
  const useful=kind!=='lift'||set?.kind==='per-hand'&&set.kg===expected&&set.reps===8;
  if(result.trace.code==='valid'&&useful)valid++;
  const example=result.value&&kind==='training'?{headline:result.value.headline,action:result.value.nextAction,signal:result.value.signalFactId}:
    kind==='lift'?set:result.value;
  if(result.value&&repeatCase&&(name===repeatCase.name||revisiting))
    recentFindings=recentJournalFindings({selection:result.value,recentFindings});
  console.log(JSON.stringify({case:name,code:result.trace.code==='valid'&&!useful?'unresolved':result.trace.code,field:result.trace.field,elapsedMs:result.trace.elapsedMs,
    httpStatus:result.trace.httpStatus,finishReason:result.trace.finishReason,
    ...(result.trace.creditCostUsd!=null?{credits:result.trace.creditCostUsd}:{}),example}));
  if(['unavailable','rate-limited','credits','configuration','credential'].includes(result.trace.code))break;
}
const passed=attempted===cases.length&&valid/cases.length>=0.9;
console.log(JSON.stringify({kind,route,attempted,valid,expected:cases.length,passed}));
if(!passed)process.exitCode=1;
