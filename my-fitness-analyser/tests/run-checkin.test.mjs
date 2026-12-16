import test from 'node:test';
import assert from 'node:assert/strict';
import {runRoutine,runCandidates,cleanCheckin,checkinFields,missingCheckin} from '../prototypes/run-checkin.js';
import {fieldNotesView} from '../prototypes/field-notes.js';

test('Run steps follow the plan, with a Tuesday-only option and no default stretches',()=>{
  const session={title:'Easy run',description:'Easy pace.'};
  const plan={meta:{lastReviewed:'2026-12-16'},runInstructions:['Applies from 16 Dec. Walk easily for 5–10 min first.',
    'On Tuesday replace part of the walk with two marching passes. No skipping or bounding.',
    'Alternate jogging and walking. Cool down with about 5 min walking.']};
  const ids=d=>runRoutine(plan,session,d).map(step=>step.id);
  assert.deepEqual(ids('2026-12-15'),['main']);
  assert.deepEqual(ids('2026-12-22'),['warmup','march','main','cooldown']);
  assert.deepEqual(ids('2026-12-25'),['warmup','main','cooldown']);
  assert.deepEqual(runRoutine({},session,'2026-12-22').map(step=>step.id),['main']);
  const runSteps=[{id:'stretch',title:'From plan',detail:'Instructions'}];
  assert.deepEqual(runRoutine(plan,{...session,runSteps},'2026-12-22'),runSteps);
});
test('Run links use the selected day and exclude activities linked elsewhere',()=>{
  const date='2026-12-22',run={id:'a',date,run:true};
  const records=[run,{...run,id:'b'},{...run,id:'c',date:'2026-12-21'},{...run,id:'d',run:false},{...run,id:'e',sourceKind:'screenshot'}];
  assert.deepEqual(runCandidates(records,date,{current:{activityId:'a'},other:{activityId:'b'}},'current'),[run]);
});
test('Shared check-in preserves intent and context while requiring a location for discomfort',()=>{
  const input={answers:{effort:4,breathing:'phrases',finish:'plenty',discomfort:'mild'},complete:true,
    intent:'easy',note:'</textarea><b>Hi</b>',context:['Heat','Other'],revision:2};
  const incomplete=cleanCheckin(input);
  assert.equal(missingCheckin(incomplete)[0],'location');
  assert.equal(incomplete.complete,false);
  const saved=cleanCheckin({...input,location:'knee'});
  assert.equal(saved.complete,true);
  assert.equal(saved.revision,2);
  assert.deepEqual(saved.context,['Heat']);
  const form=checkinFields(saved,{sport:'Run'},()=>'');
  assert.match(form,/value="easy" selected/);
  assert.doesNotMatch(form,/<b>Hi/);
  assert.equal(cleanCheckin({...saved,answers:{...saved.answers,discomfort:'none'}}).location,null);
  assert.equal(cleanCheckin(null,3).answers.effort,'3');
});
test('Treadmill run check-ins remain accessible without a route or outdoor pace analysis',()=>{
  const render=typeKey=>fieldNotesView({activity:{provider:{detail:{activityTypeDTO:{typeKey}}},records:[]},
    icon:()=>'',escape:s=>s,dateText:()=>'',sourceNote:()=>'',stats:()=>'Summary',inlineCheckin:()=>'Check-in form'});
  const run=render('treadmill_running');
  assert.match(run,/Check-in form/);
  assert.doesNotMatch(run,/session-details|Route and effort/);
  assert.doesNotMatch(render('indoor_cycling'),/Check-in form/);
});
