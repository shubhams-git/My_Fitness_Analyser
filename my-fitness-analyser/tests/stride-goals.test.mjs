import test from 'node:test';
import assert from 'node:assert/strict';
import {CloudGoals} from '../cloud/goals.mjs';
import {runningGoalProgress,weekStart,shiftDay} from '../prototypes/goal-model.js';

const monday='2026-12-14',kind='weekly-distance';
function fixture(){
  let through=0;
  const changes=[];
  const versions=[{kind,revision:2,effective_from:monday,created_at:'2026-12-14T05:00:00Z',target:20000,distance_m:null,deadline:null}];
  const days=Array.from({length:7},(_,i)=>({date:shiftDay(monday,i),sessions:i<2?[{id:'run'+i,type:'run',title:'Easy run',distanceKm:i?3:7.5,optional:!!i}]:[]}));
  const plan={schemaVersion:1,meta:{name:'Example',version:'1'},weeks:[{start:monday,id:'w',focus:'Easy',days}],templates:{},exercises:{}};
  const api={config:{owner:'test'},async json(path){
    if(path.startsWith('/rest/v1/training_goal_versions?'))return versions;
    if(path.startsWith('/rest/v1/fitness_libraries?'))return [];
    if(path==='/rest/v1/rpc/hybrid_context')return {followThrough:through};
    if(path.startsWith('/storage/v1/object/list/'))return [{name:'000000000001.json'}];
    if(path.endsWith('/test/workouts/000000000001.json'))return {plan,revision:1,logs:{}};
    throw new Error('Unexpected read '+path);
  },async request(path,{method,body}){
    assert.equal(method,'POST');
    changes.push([path,body]);
    const accepted=body.expected===versions.at(-1).revision;
    if(accepted)through=body.expected;
    return Response.json(accepted);
  }};
  const goals=new CloudGoals(api);goals.today=()=>shiftDay(monday,2);
  return {goals,versions,changes};
}
test('Account follows planned runs using the manual revision and preserves unchanged history',async()=>{
  const {goals,changes}=fixture(),manual=await goals.snapshot();
  assert.equal(manual.followingPlan,false);
  assert.equal(manual.planTargetM,7500);
  assert.equal(manual.optionalM,3000);
  const followed=await goals.save({action:'follow',kind,expectedRevision:2});
  assert.deepEqual(changes,[['/rest/v1/rpc/follow_weekly_plan',{expected:2}]]);
  assert.equal(followed.followingPlan,true);
  assert.deepEqual(followed.versions,manual.versions);
  assert.equal(followed.versions[0].target,20000);
  assert.ok(!('plan' in followed)&&!('logs' in followed));
});
test('Stale and invalid follow requests cannot overwrite the current weekly preference',async()=>{
  const {goals,changes}=fixture();
  for(const body of [{action:'follow',kind,expectedRevision:-1},{action:'follow',kind:'weight',expectedRevision:2}]){
    await assert.rejects(goals.save(body),{status:400});
  }
  assert.equal(changes.length,0);
  await assert.rejects(goals.save({action:'follow',kind,expectedRevision:1}),{status:409});
  assert.equal((await goals.snapshot()).followingPlan,false);
});
test('Saved goal history remains available during a plan outage and access errors still propagate',async()=>{
  const {goals}=fixture(),read=goals.api.json;
  let status=503;
  goals.api.json=async path=>{
    if(path.startsWith('/storage/'))throw Object.assign(new Error('unavailable'),{status});
    return read(path);
  };
  const fallback=await goals.snapshot();
  assert.equal(fallback.planUnavailable,true);
  assert.equal(fallback.planTargetM,null);
  assert.equal(fallback.versions[0].target,20000);
  status=403;
  await assert.rejects(goals.snapshot(),{status:403});
});
test('Stride goal shows optional distance separately with no remaining-distance prompt',async t=>{
  if(!globalThis.addEventListener){
    globalThis.addEventListener=()=>{};
    t.after(()=>{delete globalThis.addEventListener;});
  }
  const {goalMarkup}=await import('../prototypes/goals-view.js');
  const goal={kind,revision:1,target:7500,optionalM:3000,source:'stride',effectiveFrom:weekStart(monday)};
  for(const distanceM of [1500,8000]){
    const {weekly}=runningGoalProgress([{run:true,date:monday,distanceM}],[goal],monday);
    const markup=goalMarkup(weekly,kind);
    assert.match(markup,/Stride ceiling/);
    assert.match(markup,/3 km optional/);
    assert.doesNotMatch(markup,/to go|Target reached/);
  }
});
