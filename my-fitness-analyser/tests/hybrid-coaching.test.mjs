import assert from 'node:assert/strict';
import test from 'node:test';
import { coachingEvidence } from '../analysis/coaching-evidence.mjs';
import { providerEvidence, recordedDecision, validateDecision, decisionPrompt } from '../analysis/coaching-decision.mjs';
import { coachingContent, coachingContext } from '../prototypes/coaching-content.js';
import { eligibleRoute, RecordedAnalysis, trainingRoutes } from '../cloud/openrouter-analysis.mjs';
import { makeContext } from '../prototypes/hybrid-plan.js';
import { shiftDay } from '../prototypes/goal-model.js';

const anchor = '2026-12-16';
const recovery = {
  sleep: {days:{[anchor]:{sleepS:22020},[shiftDay(anchor,-1)]:{sleepS:26000}}},
  hrv: {days:{[shiftDay(anchor,-2)]:{overnightMs:52}}},
  wellness: {days:{[anchor]:{stepCount:83},[shiftDay(anchor,-3)]:{stepCount:16130}}}
};

function fixture() {
  const lift = {type:'strength',templateId:'secretTemplate',title:'secretTitle'};
  const plan = {meta:{name:'Hybrid'},goals:[{date:'2027-05-16',distanceKm:23}],
    exercises:{secretLift:{name:'secretLift',group:'Quads'}},
    templates:{secretTemplate:{exercises:[{exerciseId:'secretLift',sets:2}]}},
    weeks:[{days:[
      {date:shiftDay(anchor,-14),sessions:[{...lift,id:'old'}]},
      {date:shiftDay(anchor,-13),sessions:[{...lift,id:'secretFirst'}]},
      {date:shiftDay(anchor,-2),sessions:[{...lift,id:'secretMonday'}]},
      {date:shiftDay(anchor,-1),sessions:[{type:'run',distanceKm:4,id:'easy'}]},
      {date:anchor,sessions:[{...lift,id:'today'}]},
      {date:shiftDay(anchor,2),sessions:[{type:'run',distanceKm:2,id:'option',optional:true}]},
      {date:shiftDay(anchor,4),sessions:[{type:'run',distanceKm:6,id:'long'}]}
    ]}]};
  const complete={done:true,sets:{secretLift:[{load:'secret load',checked:true},{checked:true}]},notes:'secret notes'};
  const hybrid=makeContext({plan,logs:{old:complete,secretFirst:complete,secretMonday:complete}},{anchor});
  hybrid.analysis={secretMonday:{status:'reviewed',exercises:[{id:'secretLift',sets:[{checked:true},{checked:false}]}]}};
  return hybrid;
}
function build(hybrid, garminRecovery=recovery) {
  return coachingEvidence({activities:{},feedback:{},garminRecovery},
    {anchor,decisionEvidence:true,includeRecovery:true,strengthEntries:[],hybrid,goalVersions:hybrid.goalVersions});
}

test('hybrid brief compares the current Monday to Sunday plan with fourteen days of verified records',()=>{
 const hybrid=fixture(),pack=build(hybrid),{input,facts}=providerEvidence(pack.content);
 const get=id=>facts.find(f=>f.id===id)?.value;
 assert.equal(input.decision,'hybrid');
 assert.equal(input.trainingPlan.week.length,5);
 assert.equal(input.trainingPlan.recent.length,2);
 assert.deepEqual(input.trainingPlan.recent[0].reviewedSetsByGroup,{legs:1});
 assert.equal(get('plan.strength14d'),2);
 assert.equal(get('plan.completed'),1);
 assert.equal(get('plan.due'),3);
 assert.equal(get('plan.required'),4);
 assert.equal(get('plan.optional'),2000);
 assert.equal(get('plan.nextSets'),2);
 assert.equal(get('goal.weekly.target'),10000);
 assert.equal(get('wellness.sleepS.latest'),22020);
 assert.equal(get('wellness.stepCount.week'),16130);
 assert.equal(get('wellness.stepCount.latest'),83);
 assert.equal(get('wellness.overnightMs.daysAgo'),2);
 assert.doesNotMatch(JSON.stringify(input), /secret|2026-|2027-|sessionIds|gps/i);
 const review={report:recordedDecision(pack),evidence:pack.content,generatedAt:anchor,mapping:{}};
 const html=coachingContent(review);
 assert.match(html,/For your next session/);
 assert.match(html,/What counts as leg work/);
 assert.match(html,/6h 07m/);
 assert.ok(html.indexOf('For your next session') < html.indexOf('Weekly distance goal'));
 assert.match(coachingContext(review),/Running block in .* days/);
 assert.match(coachingContext(review),/52 ms 2 days ago/);
 assert.match(coachingContext(review),/83 steps so far today/);
 assert.match(decisionPrompt,/unlogged day is unknown/);
 assert.ok(validateDecision({headline:'Keep the main lifts', explanation:'Your next lift has {plan.nextSets} planned sets. Let the warm-up guide you.',
  nextAction:'Keep the load familiar.',cue:'Stop if your form changes.',signalFactId:'plan.nextSets',evidenceFactIds:['plan.nextSets','wellness.sleepS.latest'],findings:[]},facts,'hybrid'));
});

test('teaching card compares verified same-load sets without guessing about different loads or assistance',()=>{
 const hybrid=fixture();
 const sets=(kind,reps,kg)=>({status:'reviewed',exercises:[{id:'secretLift',sets:[{kind,checked:true,kg,reps}]}]});
 hybrid.analysis={secretFirst:sets('per-hand',8,12),secretMonday:sets('per-hand',10,12)};
 const pack=build(hybrid);
 assert.equal(pack.content.trainingPlan.repeatedLift.region,'legs');
 assert.match(recordedDecision(pack).insight.title,/same load/);
 hybrid.analysis.secretMonday=sets('per-hand',10,14);
 assert.equal(build(hybrid).content.trainingPlan.repeatedLift,undefined);
 hybrid.analysis.secretMonday=sets('assistance',10,12);
 assert.equal(build(hybrid).content.trainingPlan.repeatedLift,undefined);
 hybrid.analysis.secretMonday={...sets('per-hand',10,12),status:'queued'};
 assert.equal(build(hybrid).content.trainingPlan.repeatedLift,undefined);
});

test('phase, sparse data, safety overrides and edits change the coaching decision without guessing',()=>{
 const hybrid=fixture(),pack=build(hybrid,{});
 assert.match(coachingContext({evidence:pack.content}),/No reading in the past 14 days/);
 assert.doesNotMatch(JSON.stringify(providerEvidence(pack.content).input),/wellness\./);
 assert.equal(build({...hybrid,phase:'running'}).content.coachingDecision,'weekly');
 hybrid.logs.easy={done:true,runCheckin:{answers:{discomfort:'affected',breathing:'sentences'},note:'secret'}};
 const edited=build(hybrid,{});
 assert.equal(edited.content.coachingDecision,'pain');
 assert.notEqual(edited.hash,pack.hash);
 assert.doesNotMatch(JSON.stringify(providerEvidence(edited.content).input),/secret/);
 assert.match(recordedDecision(edited).verdict.text,/Protect/);
});

test('legacy sharing cannot send a new hybrid packet, and strength-only weeks can use the current notice',async()=>{
 let disclosure_version='openrouter-training-v2';
 const api={config:{owner:'test'},json:async path=>path.includes('preferences')?[{enabled:true,disclosure_version,revision:2}]:null};
 const analysis=new RecordedAnalysis(api,'training',async()=>({pack:build(fixture())}),{env:{OPENROUTER_API_KEY:'dummy'}});
 const old=await analysis.status();
 assert.equal(old.canEnhance,false);
 assert.equal(old.consent.needsReview,true);
 disclosure_version='fitness-ai-sharing-v1';
 assert.equal((await analysis.status()).canEnhance,true);
 assert.deepEqual((await analysis.status({settings:true})).routes,trainingRoutes.map(route=>route.model));
});

test('provider preflight rejects a metered or offline endpoint',async()=>{
 const route=trainingRoutes[0];
 const check=(status,price)=>eligibleRoute(async()=>Response.json({data:{endpoints:[{tag:route.provider,status,pricing:{prompt:'0',completion:price},supported_parameters:['temperature','reasoning','structured_outputs']}]}}),undefined,route);
 assert.equal(await check(0,'0'),true);
 assert.equal(await check(1,'0'),false);
 assert.equal(await check(0,'0.001'),false);
});
