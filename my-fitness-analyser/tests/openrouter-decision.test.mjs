import assert from 'node:assert/strict';
import test from 'node:test';
import { coachingEvidence } from '../analysis/coaching-evidence.mjs';
import { coachingResponseSchema, decisionReport, normalizeDecisionDraft, providerEvidence, recordedDecision, salvageDecisionFindings, validateDecision } from '../analysis/coaching-decision.mjs';
import { syntheticCoachingFixture } from '../scripts/synthetic-coaching.mjs';
import { coachingContent, coachingContext, formatFact } from '../prototypes/coaching-content.js';

test('decision evidence keeps movement separate and prioritizes pain, event and weekly goals', () => {
  const anchor = '2026-11-27';
  const library = syntheticCoachingFixture({ anchor, runLimit: 4 });
  const sessions = Object.values(library.activities).sort((a,b) => b.date.localeCompare(a.date));
  for (const [index, activity] of sessions.entries()) {
    activity.date = '2026-11-' + (27-index);
    activity.distance = [3020,7730,300,800][index];
    activity.provider={id:'000'+index,detail:{activityTypeDTO:{typeKey:['running','running','treadmill_running','walking'][index]}}};
    if(index===1){
      activity.timer=7_000;
      activity.provider.detail.coachingAnalytics={primaryBenefit:'base',hrZoneSeconds:[200,5000,800,700,300]};
    }
    activity.cadence = [160,120,150,100][index];
    activity.records = index === 0 ? Array.from({length:303}, (_, i) => ({
      distance: i*10, lat:-33, lon:151, t: i < 151 ? i*4 : 604+(i-151)*3, hr: i<151 ? 170 : 180
    })) : activity.records;
  }
  library.coachingPreferences = { event: { name:'Hallora 8 km', date: '2026-12-06', distanceM: 8000 }, hrSource:'wrist',
    intents:{[sessions[1].id]:'run_walk_z2'},kinds:{[sessions[1].id]:'walk-like'} };
  const goalVersions = [{kind:'weekly-distance',effectiveFrom:'2026-11-23',target:20000,revision:1}];
  const build = () => coachingEvidence(library, { anchor, decisionEvidence:true, strengthEntries:[], includeRecovery:true, goalVersions });
  const pack = build();
  const facts = new Map(pack.content.facts.map(fact => [fact.id, fact.value]));
  assert.deepEqual(pack.content.sessions.map(s => s.kind), ['run','run','run','walk']);
  assert.equal(pack.content.coachingDecision,'event');
  assert.equal(facts.get('goal.event.daysAway'),9);
  assert.equal(facts.get('goal.weekly.easyZ2Distance'),7730);
  assert.equal(facts.get('goal.weekly.nonRunMovement'),800);
  assert.equal(facts.get('goal.weekly.current'),3020+7730+300);
  assert.equal(facts.get('volume.28d.recent.distance'),3020+7730+300);
  assert.equal(facts.get('s02.z2Pct'),100*5000/7000);
  assert.equal(facts.get('s01.firstHalfPace'),400);
  assert.equal(facts.get('s01.secondHalfPace'),300);
  assert.equal(facts.get('s01.firstHalfHr'),170);
  assert.equal(facts.get('s01.secondHalfHr'),180);
  const { input } = providerEvidence(pack.content);
  assert.doesNotMatch(JSON.stringify(input), /recovery\.|sessionIds|volume\.28d\.previous/);
  assert.match(input.facts, /goal.event.daysAway = 9 days/);
  assert.equal(input.goalContext.event.name,'Hallora 8 km');
  assert.equal(input.today,'Fri');
  assert.equal(input.goalContext.weekly.daysLeftIncludesToday,false);
  assert.equal(input.athlete.hrSource,'wrist');
  assert.deepEqual(input.sessions.map(s=>s.ref),['s01','s02','s03']);
  assert.equal(input.sessions[1].intent,'run_walk_z2');
  library.feedback[sessions[1].id]={intent:'tempo'};
  assert.equal(build().content.sessions[1].intent,'tempo');
  library.feedback[sessions[1].id]={intent:null};
  assert.equal(build().content.sessions[1].intent??null,null);
  assert.equal(build().content.sessions[1].kind,'run');
  delete library.feedback[sessions[1].id];
  assert.equal(input.sessions[1].garminBenefit,'base');
  assert.deepEqual(input.otherWorkouts.map(s=>s.sport),['walking']);
  assert.doesNotMatch(input.facts,/walkLikeCurrent|runShare|runOnlyCurrent/);
  assert.doesNotMatch(input.facts,/week\.recent|calendarWeek|history\.ratedRuns|history\.checkedRuns/);
  assert.match(coachingContent({ report:recordedDecision(pack), evidence:pack.content, mapping:{}, generatedAt:anchor }), /Decision cue/);
  library.coachingPreferences.event = null;
  assert.equal(build().content.coachingDecision,'weekly');
  library.feedback[sessions[0].id] = { answers:{discomfort:'mild'} };
  assert.equal(build().content.coachingDecision,'pain');
});

test('decision validation rejects made-up numbers, unknown citations, filler and reversed changes', () => {
  const facts = [{id:'s01.splitChange',value:-34,unit:'s/km'}, {id:'s01.openingSplit',value:360,unit:'s/km'}];
  const valid = {headline:'Repeat a familiar opening',explanation:'You ran faster by {s01.splitChange}. Repeat the opening to test the finish.',
    nextAction:'Open at {s01.openingSplit}.',cue:'Ease off if you cannot finish a sentence.',
    signalFactId:'s01.splitChange',evidenceFactIds:facts.map(f=>f.id),findings:[]};
  assert.equal(validateDecision(valid,facts,'pattern'),valid);
  for(const explanation of [
    'You ran slower by {s01.splitChange}. Repeat the opening to test the finish.',
    'You slowed by 34 seconds. Repeat the opening to test the finish.',
    'You ran faster by {s01.missing}. Repeat the opening to test the finish.',
    'You ran faster by {s01.splitChange}. Keep it up.',
    'That was not a real run. The opening was {s01.openingSplit}.'
  ]) assert.throws(()=>validateDecision({...valid,explanation},facts,'pattern'));
});

test('coaching settings and session check-ins have separate save routes', async () => {
  const { privateHandler } = await import('../cloud/handler.mjs');
  const id = 'fixture-run';
  const record = { activities:{[id]:{source:'Garmin Connect',sport:'Run'},walk:{source:'Garmin Connect',sport:'Walk'}}, feedback:{[id]:{revision:2,note:'Private note'}} };
  const origin = 'https://example.test';
  const api = { config:{owner:'fixture-owner'} };
  const library = {
    coachingSettings:async()=>record.coachingPreferences,
    saveCoachingSetting:async(key,value)=>{record.coachingPreferences={...record.coachingPreferences,[key]:value};},
    save:async(id,draft)=>{record.feedback[id]=draft;return draft;}
  };
  async function call(body,route='coaching-input',method='POST') {
    const response={setHeader(){},end(payload){this.body=JSON.parse(payload);}};
    await privateHandler({method,headers:{origin},body},response,route,{
      env:{FITNESS_CLOUD_ENABLED:'1'},configReader:()=>({origin}),auth:async()=>api,libraryFactory:()=>library
    });
    return response;
  }
  const event={name:'Hallora 8 km',date:'2026-12-06',distanceM:8000};
  assert.equal((await call({action:'event',event})).statusCode,200);
  assert.equal((await call({action:'hr-source',source:'wrist'})).statusCode,200);
  assert.deepEqual((await call(undefined,'coaching-input','GET')).body,{event,hrSource:'wrist'});
  assert.equal((await call({action:'intent',id,intent:'easy_z2'})).statusCode,400);
  assert.deepEqual(record.feedback[id],{revision:2,note:'Private note'});
  const draft={...record.feedback[id],intent:'easy_z2'};
  assert.deepEqual((await call({id,draft},'feedback')).body,draft);
  assert.deepEqual(record.feedback[id],draft);
});

test('the latest ten runs keep their check-ins and citations extend past the displayed picks', () => {
  const sessions = [0,5,10,17,18,19,20,21,22,23,24,32].map((daysAgo,i)=>({ref:'s'+String(i+1).padStart(2,'0'),kind:'run',daysAgo,effort:i+1}));
  const facts = sessions.flatMap(({ref,daysAgo})=>[
    {id:ref+'.distanceM',value:3000,unit:'m'}, {id:ref+'.daysAgo',value:daysAgo,unit:'days'},
    {id:ref+'.maxHrBpm',value:180,unit:'bpm'}, {id:ref+'.activityTrainingLoad',value:75,unit:'points'}
  ]);
  const packet = providerEvidence({sessions,facts,goalContext:{},coachingDecision:'pattern',today:'Sat'});
  assert.deepEqual(packet.input.sessions.map(s=>[s.daysAgo,s.checkin.effort]),sessions.slice(0,10).map(s=>[s.daysAgo,s.effort]));
  assert.match(packet.input.facts,/s02.activityTrainingLoad/);
  assert.doesNotMatch(packet.input.facts,/s11.maxHrBpm|s12/);
  const value={
    headline:'Repeat the recent distance',explanation:'You ran {s01.distanceM} today and {s02.distanceM} earlier. The latest run registered {s01.maxHrBpm} at peak.',
    nextAction:'Try the same distance as {s03.distanceM} if comfortable.',cue:'At halfway, shorten the outing if the familiar {s04.distanceM} feels out of reach.',
    signalFactId:'s01.distanceM',evidenceFactIds:['s01.distanceM','s02.distanceM'],findings:[{
      title:'Your last run registered noticeable load',tag:'data',body:'Garmin recorded {s01.activityTrainingLoad}. Check how that effort felt before extending the route.'
    }]
  };
  assert.equal(validateDecision(value,packet.facts,'pattern'),value);
  const report=decisionReport(value,'test');
  assert.equal(report.verdict.evidenceFactIds.length,2);
  assert.equal(report.verdict.factIds.length,5);
  assert.deepEqual(report.findings[0].factIds,['s01.activityTrainingLoad']);
});

test('weekly coaching diagnoses individual failures from completed model drafts', () => {
  const facts=[
    {id:'goal.weekly.remaining',value:6022,unit:'m'}, {id:'goal.weekly.daysLeft',value:1,unit:'days'},
    {id:'load.recorded7d',value:224,unit:'points'}, {id:'s02.hrBpm',value:160,unit:'bpm'}
  ];
  const valid={
    headline:'Keep the next run aerobic',
    explanation:'You have {goal.weekly.remaining} left. The week ends in {goal.weekly.daysLeft}.',
    nextAction:'Let breathing guide the effort. Turn back if keeping it steady takes work.',
    cue:'Ease off if you cannot finish a sentence.',
    signalFactId:'goal.weekly.remaining',evidenceFactIds:['goal.weekly.remaining','load.recorded7d'],findings:[]
  };
  assert.equal(validateDecision(valid,facts,'weekly'),valid);
  const redundantDay = {...valid,explanation:'You have {goal.weekly.remaining} left. The week ends in {goal.weekly.daysLeft} day.'};
  assert.equal(validateDecision(normalizeDecisionDraft(redundantDay,facts),facts,'weekly').explanation,valid.explanation);
  const window = {...valid,explanation:'Recent 28 day running volume is recorded. Review the last 28 days.'};
  assert.match(normalizeDecisionDraft(window,[...facts,{id:'volume.28d.recent.distance',unit:'m'}]).explanation,
    /twenty-eight-day running volume.*last twenty-eight days/);
  assert.match(normalizeDecisionDraft(window,facts).explanation,/twenty-eight-day/);
  const sample={...valid,explanation:'The run covered {goal.weekly.remaining} km at {s02.hrBpm} bpm. Compare 7-day load, 14 day volume, prior 28 days and Zone 2 VO2 max.'};
  const normalized=normalizeDecisionDraft(sample,facts);
  assert.equal(normalized.explanation,'The run covered {goal.weekly.remaining} at {s02.hrBpm}. Compare seven-day load, fourteen-day volume, prior twenty-eight days and Zone Two aerobic capacity.');
  assert.equal(validateDecision(normalized,facts,'weekly'),normalized);
  assert.throws(()=>validateDecision(normalizeDecisionDraft({...valid,cue:'Use 149 bpm.'},facts),facts,'weekly'),/Bare numeric text "149"/);
  assert.throws(()=>validateDecision(normalizeDecisionDraft({...valid,cue:'Hold your heart-rate Zone 2.'},facts),facts,'weekly'),/Personal zones require matching reviewed facts/);
  assert.equal(validateDecision({...valid,explanation:'steady '.repeat(98)+'effort. Rest.'},facts,'weekly').explanation.split(' ').length,100);
  for(const [field,limit] of [['explanation',100],['nextAction',70],['cue',45],['findings.body',75]]){
    const over='steady '.repeat(limit)+'steady.';
    const draft=field==='findings.body'?{...valid,findings:[{title:'Take a shorter route',tag:'watch',body:over}]}:{...valid,[field]:over};
    assert.throws(()=>validateDecision(draft,facts,'weekly'),new RegExp(field+': '+(limit+1)+' words exceeds the limit of '+limit));
  }
  assert.equal(coachingResponseSchema(facts,'weekly').properties.signalFactId.enum,undefined);
  assert.equal(validateDecision({...valid,signalFactId:'load.recorded7d',cue:'',
    evidenceFactIds:['load.recorded7d']},facts,'weekly').signalFactId,'load.recorded7d');
  assert.throws(()=>validateDecision({...valid,explanation:'You picked up pace without extra cardiovascular cost.'},facts,'weekly'),/physiological cost/);
  assert.throws(()=>validateDecision({...valid,nextAction:'Run {history.longestRun} tomorrow.'},
    [...facts,{id:'history.longestRun',value:21000,unit:'m'}],'weekly'),/comparable recent effort/);
  assert.throws(()=>validateDecision({...valid,explanation:'Garmin labeled this VO2max. You have {goal.weekly.remaining} left.'},facts,'weekly'),/explanation: Bare numeric text "VO2max"/);
  assert.throws(()=>validateDecision({...valid,explanation:'You have {goal.weekly.remaining} left. The week ends in {goal.weekly.daysLeft} day.'},facts,'weekly'),/Redundant unit "day"/);
  assert.throws(()=>validateDecision({...valid,nextAction:'Keep heart rate near or below {s02.hrBpm}.'},facts,'weekly'),/not a target ceiling/);
  assert.throws(()=>validateDecision({...valid,cue:'If sleep is worse than baseline, ease off.'},facts,'weekly'),/Sleep comparisons need/);
  assert.throws(()=>validateDecision({...valid,findings:[{tag:'watch',title:'watch',body:valid.explanation}]},facts,'weekly'),/findings.title/);
});

test('accidental starts stay in the record and out of coaching volume while deliberate short runs remain', () => {
  const anchor='2026-11-28';
  const library={activities:{},feedback:{},coachingPreferences:{intents:{short:'easy_z2'}}};
  for(const [id,distance,timer,cadence,typeKey] of [
    ['micro',6,20,120,'running'],['stationary',6,317,40,'running'],['short',71,70,40,'running'],
    ['longer',80,120,160,'treadmill_running'],['regular',3019,1800,85,'running']
  ]){
    library.activities[id]={id,date:anchor,sport:'Run',source:'Garmin Connect',distance,timer,cadence,
      provider:{id,detail:{activityTypeDTO:{typeKey}}}};
  }
  const goalVersions=[{kind:'weekly-distance',effectiveFrom:'2026-11-23',target:20000,revision:1}];
  const pack=coachingEvidence(library,{anchor,decisionEvidence:true,strengthEntries:[],goalVersions});
  const facts=Object.fromEntries(pack.content.facts.map(f=>[f.id,f.value]));
  assert.equal(facts['goal.weekly.current'],3182);
  assert.equal(facts['volume.28d.recent.runs'],3);
  assert.equal(facts['volume.28d.recent.distance'],3170);
  assert.ok(!Object.values(pack.mapping).includes('micro'));
  assert.ok(!Object.values(pack.mapping).includes('stationary'));
  for(const id of ['short','longer','regular']) assert.ok(Object.values(pack.mapping).includes(id));
  assert.ok(Object.hasOwn(library.activities,'micro'));
});

test('next-session restrictions and walk breaks do not reclassify logged runs', () => {
  const facts=[{id:'goal.weekly.remaining',value:6200,unit:'m'},{id:'goal.weekly.daysLeft',value:1,unit:'days'}];
  const draft={
    headline:'Keep the next run aerobic',
    explanation:'The goal has {goal.weekly.remaining} remaining. The week ends in {goal.weekly.daysLeft}.',
    nextAction:'Do not run the remaining distance just to meet the goal. Take a short walk break if you cross your usual cap.',
    cue:'If breathing gets labored, walk until it settles.',
    signalFactId:'goal.weekly.remaining',evidenceFactIds:['goal.weekly.remaining','goal.weekly.daysLeft'],findings:[]
  };
  assert.equal(validateDecision(draft,facts,'weekly'),draft);
  const badFinding = { title:'Recent load warrants care', tag:'watch', body:'Your 28 day load was high. Keep the next run easy.' };
  assert.deepEqual(salvageDecisionFindings({...draft,findings:[badFinding]},facts,'weekly'),draft);
  assert.equal(salvageDecisionFindings({...draft,nextAction:'Run 7 km tomorrow.',findings:[badFinding]},facts,'weekly'),null);
  for(const explanation of ['That was not a real run. Repeat a familiar route.', 'That was walk-like. Keep the effort steady.'])
    assert.throws(()=>validateDecision({...draft,explanation},facts,'weekly'),/explanation: Reclassified recorded running with/);
});


test('duration formatting uses hours and minutes for sleep and long runs', () => {
  for(const [id,value,expected] of [
    ['recovery.sleep.change',3970.2,'1h 06m'], ['recovery.sleep.baseline',26681,'7h 25m'],
    ['recovery.sleep.short',2700,'45m'], ['recovery.sleep.change',-3970.2,'-1h 06m'],
    ['s01.durationS',3600,'1h 00m'], ['s01.best400',98,'1:38'], ['s01.durationS',-98,'-1:38']
  ]) assert.equal(formatFact({id,value,unit:'s'}),expected);
});

test('coaching shows a distinct, fact-backed teaching card and discards unsafe or duplicate insights', () => {
  const facts=[
    {id:'s01.distanceM',value:6000,unit:'m',label:'Recorded distance',sessionIds:[]},
    {id:'s01.daysAgo',value:1,unit:'days',label:'Run age',sessionIds:[]},
    {id:'history.medianRunPace',value:330,unit:'s/km',label:'Median run pace',sessionIds:[]}
  ];
  const valid={headline:'Keep the session easy',explanation:'Your last run covered {s01.distanceM}. Staying conversational gives you a familiar effort reference.',
    nextAction:'Repeat a familiar route.',cue:'Ease off if full sentences become difficult.',
    signalFactId:'s01.distanceM',evidenceFactIds:['s01.distanceM','s01.daysAgo'],findings:[]};
  const insight={title:'Why medians are useful',body:'Your median run pace is {history.medianRunPace}. A single unusually fast outing has less influence on this summary.'};
  const decision=validateDecision({...valid,insight},facts,'pattern');
  assert.deepEqual(decision.insight,insight);
  const report=decisionReport(decision,'test',facts);
  const markup=coachingContent({report,evidence:{facts,sessions:[]},mapping:{},generatedAt:'2026-11-28'});
  assert.match(markup,/Worth knowing/);
  assert.match(markup,/5:30 \/km/);
  assert.match(markup,/Decision cue/);
  assert.ok(coachingResponseSchema(facts,'pattern').required.includes('insight'));
  for(const body of [valid.explanation,'The unseen pace was {unknown.pace}.','The pace was 180.','Sleep was below baseline. The median pace was {history.medianRunPace}.'])
    assert.equal(validateDecision({...valid,insight:{...insight,body}},facts,'pattern').insight,null);
  assert.equal(decisionReport(valid,'test',facts).insight,undefined);
  assert.match(decisionReport(valid,'test',facts,{recorded:true}).insight.body,/median recorded run pace/);
  const sharedEvidence={title:'Distance leaves effort open',body:'At {s01.distanceM}, effort can still vary with the route and how the athlete feels.'};
  assert.deepEqual(validateDecision({...valid,insight:sharedEvidence},facts,'pattern').insight,sharedEvidence);
});

test('coaching links to the settings and the precise run without offering inline editors',()=>{
 const review={mapping:{s01:'fit-one',s02:'fit-two'},evidence:{facts:[],sessions:[
  {ref:'s01',kind:'run',daysAgo:0,intent:'easy_z2'},{ref:'s02',kind:'run',daysAgo:1}
 ]}};
 const markup=coachingContext(review,{event:{name:'Run & race',date:'2026-12-06',distanceM:8000},hrSource:'wrist'});
 assert.match(markup,/Run &amp; race.*6 Dec 2026.*8 km/);
 assert.match(markup,/\/account#upcoming-event/);
 assert.match(markup,/\/account#heart-rate-source/);
 assert.match(markup,/Easy Zone 2/);
 assert.match(markup,/Intent not set/);
 assert.match(markup,/activity=fit-one&amp;edit=1#run-intent/);
 assert.match(markup,/activity=fit-two&amp;edit=1#run-intent/);
 assert.doesNotMatch(markup,/<(?:form|input|select|button)\b/);
});
