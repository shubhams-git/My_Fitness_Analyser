import assert from 'node:assert/strict';
import test from 'node:test';
import { coachingEvidence } from '../analysis/coaching-evidence.mjs';
import { decisionReport, providerEvidence, recordedDecision, validateDecision } from '../analysis/coaching-decision.mjs';
import { syntheticCoachingFixture } from '../scripts/synthetic-coaching.mjs';
import { coachingContent } from '../prototypes/coaching-content.js';

test('decision evidence keeps movement separate and prioritizes pain, event and weekly goals', () => {
  const anchor = '2026-11-27';
  const library = syntheticCoachingFixture({ anchor, runLimit: 3 });
  const sessions = Object.values(library.activities).sort((a,b) => b.date.localeCompare(a.date));
  for (const [index, activity] of sessions.entries()) {
    activity.date = '2026-11-' + (27-index);
    activity.distance = [3020,7730,300][index];
    activity.cadence = [160,120,150][index];
    activity.records = index === 0 ? Array.from({length:303}, (_, i) => ({
      distance: i*10, lat:-33, lon:151, t: i < 151 ? i*4 : 604+(i-151)*3, hr: i<151 ? 170 : 180
    })) : activity.records;
  }
  library.coachingPreferences = { event: { name:'Hallora 8 km', date: '2026-12-06', distanceM: 8000 }, hrSource:'wrist' };
  const goalVersions = [{kind:'weekly-distance',effectiveFrom:'2026-11-23',target:20000,revision:1}];
  const build = () => coachingEvidence(library, { anchor, decisionEvidence:true, strengthEntries:[], includeRecovery:true, goalVersions });
  const pack = build();
  const facts = new Map(pack.content.facts.map(fact => [fact.id, fact.value]));
  assert.deepEqual(pack.content.sessions.map(s => s.kind), ['run','walk-like','fragment']);
  assert.equal(pack.content.coachingDecision,'event');
  assert.equal(facts.get('goal.event.daysAway'),9);
  assert.equal(facts.get('goal.weekly.runOnlyCurrent'),3020);
  assert.equal(facts.get('goal.weekly.walkLikeCurrent'),7730);
  assert.equal(facts.get('goal.weekly.otherCurrent'),300);
  assert.equal(facts.get('goal.weekly.current'),3020+7730+300);
  assert.equal(facts.get('s01.firstHalfPace'),400);
  assert.equal(facts.get('s01.secondHalfPace'),300);
  assert.equal(facts.get('s01.firstHalfHr'),170);
  assert.equal(facts.get('s01.secondHalfHr'),180);
  const { input } = providerEvidence(pack.content);
  assert.doesNotMatch(JSON.stringify(input), /recovery\.|sessionIds|volume\.28d\.previous|s02\.openingSplit/);
  assert.match(input.facts, /goal.event.daysAway = 9 days/);
  assert.equal(input.goalContext.event.name,'Hallora 8 km');
  assert.equal(input.today,'Fri');
  assert.equal(input.goalContext.weekly.daysLeftIncludesToday,false);
  assert.equal(input.athlete.hrSource,'wrist');
  assert.deepEqual(input.sessions.map(s=>s.ref),['s01']);
  assert.doesNotMatch(input.facts,/week\.recent|calendarWeek|history\.ratedRuns|history\.checkedRuns/);
  assert.match(coachingContent({ report:recordedDecision(pack), evidence:pack.content, mapping:{}, generatedAt:anchor }), /Mid-run cue/);
  library.coachingPreferences.kinds = { [sessions[1].id]: 'run' };
  assert.equal(build().content.sessions[1].kind,'run');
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
    'You ran faster by {s01.splitChange}. Keep it up.'
  ]) assert.throws(()=>validateDecision({...valid,explanation},facts,'pattern'));
});

test('coaching input persists an owner event and class override and keeps existing check-in notes', async () => {
  const { privateHandler } = await import('../cloud/handler.mjs');
  const id = 'fixture-run';
  const record = { activities:{[id]:{}}, feedback:{[id]:{revision:2,note:'Private note'}} };
  const origin = 'https://example.test';
  const api = { config:{owner:'fixture-owner'} };
  const library = {
    read:async()=>record, mutate:async change=>change(record),
    save:async (activity,draft)=>{record.feedback[activity]=draft;}
  };
  async function post(body) {
    const response={setHeader(){},end(payload){this.body=JSON.parse(payload);}};
    await privateHandler({method:'POST',headers:{origin},body},response,'coaching-input',{
      env:{FITNESS_CLOUD_ENABLED:'1'},configReader:()=>({origin}),auth:async()=>api,libraryFactory:()=>library
    });
    return response;
  }
  const event={name:'Hallora 8 km',date:'2026-12-06',distanceM:8000};
  assert.equal((await post({action:'event',event})).statusCode,200);
  assert.deepEqual(record.coachingPreferences.event,event);
  assert.equal((await post({action:'kind',id,kind:'walk-like'})).statusCode,200);
  assert.equal(record.coachingPreferences.kinds[id],'walk-like');
  assert.equal((await post({action:'kind',id:'another-member',kind:'walk-like'})).statusCode,404);
  const answers={breathing:'sentences',finish:'plenty',discomfort:'none',effort:'4'};
  assert.equal((await post({action:'checkin',id,revision:1,answers})).statusCode,409);
  assert.equal((await post({action:'checkin',id,revision:2,answers})).statusCode,200);
  assert.equal(record.feedback[id].note,'Private note');
  assert.deepEqual(record.feedback[id].answers,answers);
});

test('tiers keep all recent run check-ins and derive citations beyond the displayed picks', () => {
  const sessions = [0,5,10,17,32].map((daysAgo,i)=>({ref:'s0'+(i+1),kind:'run',daysAgo,effort:i+1}));
  const facts = sessions.flatMap(({ref,daysAgo})=>[
    {id:ref+'.distanceM',value:3000,unit:'m'}, {id:ref+'.daysAgo',value:daysAgo,unit:'days'},
    {id:ref+'.maxHrBpm',value:180,unit:'bpm'}, {id:ref+'.activityTrainingLoad',value:75,unit:'points'}
  ]);
  const packet = providerEvidence({sessions,facts,goalContext:{},coachingDecision:'pattern',today:'Sat'});
  assert.deepEqual(packet.input.sessions.map(s=>[s.daysAgo,s.checkin.effort]),[[0,1],[5,2],[10,3],[17,4]]);
  assert.match(packet.input.facts,/s02.activityTrainingLoad/);
  assert.doesNotMatch(packet.input.facts,/s03.maxHrBpm|s05/);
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
