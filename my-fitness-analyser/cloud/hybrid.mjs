import {cloudWorkouts} from './workouts.mjs';
import {buildLifts,rpc} from './lift-records.mjs';
import {makeContext,scheduleRows} from '../prototypes/hybrid-plan.js';
import {shiftDay} from '../prototypes/goal-model.js';

export function joinRecords(state,options,db={},local=false){
  const context=makeContext(state,options,db),analysis=Object.create(null);
  for(const row of buildLifts(state)){
    const record=local?null:db.analysis?.[row.id];
    analysis[row.id]=record?.hash===row.hash&&Array.isArray(record.value?.exercises)?
      {exercises:record.value.exercises,status:record.status,model:record.model}:{exercises:row.value.exercises,status:'parsed'};
  }
  return {...context,analysis};
}

export async function loadTrainingContext(api,options){
  const [state,db,prefs]=await Promise.all([cloudWorkouts(api),rpc(api,'hybrid_context').catch(()=>null),
    options.event===undefined?api.json('/rest/v1/fitness_libraries?select=event:state->coachingPreferences->event').catch(()=>[]):[]]);
  return joinRecords(state,{...options,event:options.event??prefs?.[0]?.event},db??{});
}

export function projectHybrid(ctx,dataset,light=false){
  if(!ctx?.plan)return null;
  const {plan,logs,analysis,phase,weekStart,planTargetM,optionalM,blockStart,followingPlan}=ctx;
  const {anchor,sessions}=dataset;
  const from=light?shiftDay(anchor,-13):dataset.window==='all'?'':shiftDay(anchor,-90);
  const until=light?shiftDay(weekStart,6):null;
  const rows=scheduleRows(plan,logs,sessions,anchor).filter(s=>s.date>=from&&(!until||s.date<=until));
  const history=[];
  if(!light)for(const row of rows){
    const record=analysis[row.id];
    if(row.type!=='strength'||!record||row.date>anchor)continue;
    history.push({date:row.date,id:row.id,status:record.status,exercises:record.exercises.map(e=>({
      ...e,name:plan.exercises[e.id]?.name,group:plan.exercises[e.id]?.group
    }))});
  }
  return {phase,weekStart,blockStart,rows,history,planTargetM,optionalM,followingPlan};
}
