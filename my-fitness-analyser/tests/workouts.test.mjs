import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readImport,setRows,setProgress,validatePlan,applyWorkoutChange} from '../prototypes/workout-model.js';
import {localWorkouts,cloudWorkouts} from '../cloud/workouts.mjs';
import {privateHandler} from '../cloud/handler.mjs';
import {CloudError} from '../cloud/supabase.mjs';

const lift={exerciseId:'row',reps:'8–10',sets:2};
const plan={schemaVersion:1,meta:{name:'Fixture',version:'1'},
  exercises:{row:{name:'Row'}},templates:{a:{title:'Pull',exercises:[lift]}},
  weeks:[{id:'w',focus:'Base',start:'2027-01-03',days:Array.from({length:7},(_,i)=>({
    date:'2027-01-0'+(i+3),sessions:i?[]:[{id:'lift',type:'strength',templateId:'a',title:'Pull'}]}))}]};
const change={revision:0,action:'import',plan,logs:{}};
const log={revision:1,action:'log',id:'lift',log:{sets:{row:[{reps:'8',load:'25',checked:true}]},notes:'Test'}};
const bytes=(v,owner='local')=>Buffer.from(JSON.stringify({...v,owner}));

test('workout import enforces full calendar weeks, valid references and unique sessions',()=>{
  assert.deepEqual(readImport(JSON.stringify(plan),{}).plan,plan);
  for(const modify of [p=>p.weeks[0].days.pop(),p=>p.weeks[0].days[1].date='2027-01-09',
    p=>p.weeks[0].days[1].sessions.push(p.weeks[0].days[0].sessions[0]),
    p=>delete p.templates.a,p=>delete p.exercises.row,p=>p.templates.a.exercises[0].sets=0]){
    const copy=structuredClone(plan);modify(copy);assert.throws(()=>validatePlan(copy));
  }
});
test('Stride backups keep separate set loads and drafts, plan refresh preserves all logs',()=>{
  const past={loads:{row:'20/25'},reps:{row:'9/8'},exerciseCompletion:{row:true}};
  const data=readImport(JSON.stringify({kind:'stride-full-backup',plan,logs:{lift:past}}),{old:{notes:'test'}});
  assert.deepEqual(setRows(data.logs.lift,lift)[1],{load:'25',reps:'8',checked:true});
  assert.equal(data.added,1);
  const state=applyWorkoutChange({revision:0,logs:data.logs},change);
  assert.deepEqual(state.logs,data.logs);
  assert.throws(()=>applyWorkoutChange(state,{...log,id:'unknown'}));
});
test('local workout drafts survive restart and a concurrent edit cannot overwrite them',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'mfa-workouts-'));
  try{
    const url=pathToFileURL(dir+'/'),save=localWorkouts(url);
    await save(bytes(change));
    const result=await Promise.allSettled([save(bytes(log)),save(bytes(log))]);
    assert.equal(result[1].reason.status,409);
    assert.deepEqual((await localWorkouts(url)()).logs.lift,log.log);
  }finally{await rm(dir,{recursive:true,force:true});}
});
test('member storage uses immutable owner-prefixed objects and rejects stale, duplicate and mismatched saves',async()=>{
  const objects=new Map(),root='/storage/v1/object/fitness-private/';
  const api={config:{owner:'a'},async json(path,options){
    if(options){
      assert.equal(path,'/storage/v1/object/list/fitness-private');
      const dir=root+options.body.prefix;
      return [...objects.keys()].filter(k=>k.startsWith(dir)).sort().reverse().map(k=>({name:k.slice(dir.length)}));
    }
    return structuredClone(objects.get(path));
  },async request(path,options){
    assert.equal(options.headers['x-upsert'],'false');
    if(objects.has(path))return {ok:false,status:409};
    objects.set(path,options.body);return {ok:true};
  }};
  await cloudWorkouts(api,bytes(change,'a'));
  const results=await Promise.allSettled([cloudWorkouts(api,bytes(log,'a')),cloudWorkouts(api,bytes(log,'a'))]);
  assert.equal(results.filter(r=>r.reason?.status===409).length,1);
  assert.deepEqual((await cloudWorkouts(api)).logs.lift,log.log);
  await assert.rejects(cloudWorkouts(api,bytes(log,'a')),e=>e.status===409);
  api.config.owner='b';
  assert.equal((await cloudWorkouts(api)).plan,null);
  await assert.rejects(cloudWorkouts(api,bytes(change,'a')),e=>e.status===403);
});
test('hosted workouts reject anonymous access before storage',async()=>{
  const res={setHeader(){},end(){}};
  await privateHandler({method:'GET',url:'/api/private?route=workouts'},res,'workouts',
    {env:{VERCEL:'1'},configReader:()=>({}),auth:async()=>{throw new CloudError(401,'Sign in');}});
  assert.equal(res.statusCode,401);
});

test('planned, measured and completed sets stay distinct across a partial finish',()=>{
  const partial={done:true,sets:{row:[
    {load:'25',reps:'8',checked:false},
    {load:'',reps:'',checked:true},
    {load:'  ',reps:'',checked:false}
  ]}};
  const rows=setRows(partial,lift);
  assert.deepEqual(setProgress(rows),{total:3,checked:1,entered:1});
  assert.equal(rows[0].checked,false);
  assert.deepEqual(setProgress(setRows({},lift)),{total:2,checked:0,entered:0});
  const legacy={loads:{row:'20/25'},reps:{row:'9/8'},exerciseCompletion:{row:true}};
  assert.deepEqual(setProgress(setRows(legacy,lift)),{total:2,checked:2,entered:2});
});
