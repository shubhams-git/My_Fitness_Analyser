// Stride v1 plan plus independent logs keyed by stable session ID.
const record=v=>v && typeof v==='object' && !Array.isArray(v);
const key=v=>typeof v==='string' && /^[\w.:-]{1,150}$/.test(v) && !(v in Object.prototype);
const label=v=>typeof v==='string' && v.trim().length>0;
const check=(ok,message)=>{if(!ok)throw new Error(message);};
const validDate=s=>typeof s==='string' && /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
export const days=plan=>plan.weeks.flatMap(w=>w.days);
export function validatePlan(plan){
  check(plan?.schemaVersion===1 && label(plan.meta?.name) && label(plan.meta.version),'Choose a Stride version 1 plan.');
  check(record(plan.exercises)&&record(plan.templates),'Missing exercises or templates.');
  for(const [id,e] of Object.entries(plan.exercises)){
    check(key(id)&&label(e?.name)&&(!e.cues||Array.isArray(e.cues)&&e.cues.every(label)),'Check the exercise names and instructions.');
  }
  for(const [id,t] of Object.entries(plan.templates)){
    const used=new Set();
    check(key(id)&&label(t?.title)&&Array.isArray(t.exercises)&&t.exercises.length>0&&t.exercises.length<=80,'Invalid strength template.');
    for(const e of t.exercises){
      check(key(e?.exerciseId)&&Object.hasOwn(plan.exercises,e.exerciseId)&&!used.has(e.exerciseId)&&Number.isInteger(e.sets)&&e.sets>=1&&e.sets<=20&&label(e.reps),'Check exercises, sets and reps in '+t.title+'.');
      used.add(e.exerciseId);
    }
  }
  check(Array.isArray(plan.weeks)&&plan.weeks.length>0&&plan.weeks.length<=104,'Choose a plan with 1–104 weeks.');
  const ids=new Set();
  let prev;
  for(const [i,w] of plan.weeks.entries()){
    check(label(w?.id)&&label(w.focus)&&validDate(w.start)&&Array.isArray(w.days)&&w.days.length===7&&w.days[0]?.date===w.start,'Week '+(i+1)+' needs a start date, focus, ID and seven days.');
    for(const d of w.days){
      check(validDate(d?.date)&&(!prev||Date.parse(d.date)-Date.parse(prev)===86400000)&&Array.isArray(d.sessions),'Check the calendar dates in week '+(i+1)+'.');
      prev=d.date;
      for(const s of d.sessions){
        check(key(s?.id)&&!ids.has(s.id)&&label(s.title)&&['run','strength','rest','conditioning','cardio'].includes(s.type),'Invalid or repeated session on '+d.date+'.');
        ids.add(s.id);
        if(s.type==='strength')check(key(s.templateId)&&Object.hasOwn(plan.templates,s.templateId),'Missing strength workout on '+d.date+'.');
        if(s.type==='run')check(Number.isFinite(s.distanceKm)&&s.distanceKm>0&&s.distanceKm<=150,'Check distance on '+d.date+'.');
        if(['cardio','conditioning'].includes(s.type))check(Number.isFinite(s.minutes)&&s.minutes>=1&&s.minutes<=500,'Check minutes on '+d.date+'.');
      }
    }
  }
  check(ids.size<=1200,'Choose a plan with at most 1,200 sessions.');
  return plan;
}
export function validateLogs(logs){
  check(record(logs),'Invalid workout history.');
  for(const [id,l] of Object.entries(logs)){
    check(key(id)&&record(l)&&(!('done' in l)||typeof l.done==='boolean'),'Invalid workout log.');
    for(const name of ['loads','reps','exerciseCompletion','sets','exerciseNotes']){
      if(l[name]==null)continue;
      check(record(l[name])&&Object.keys(l[name]).every(key),'Invalid exercise history.');
    }
    for(const rows of Object.values(l.sets||{}))check(Array.isArray(rows)&&rows.length<=40&&rows.every(record),'Check saved sets.');
  }
  return logs;
}
export function readImport(raw,current){
  let input;
  try{input=JSON.parse(raw.trim().replace(/^```json\s*|\s*```$/gi,''));}
  catch{throw new Error('Could not read JSON. Select the complete plan or backup file.');}
  const backup=input?.kind==='stride-full-backup'||input?.kind==='mfa-workouts';
  const plan=validatePlan(backup?input.plan:input);
  const incoming=validateLogs(backup?input.logs:{});
  const logs={...incoming,...current};
  return {plan,logs,added:Object.keys(logs).length-Object.keys(current).length};
}
// An entered load does not imply completion, and a checked set may have no measurements.
export const setProgress=rows=>({
  total:rows.length,
  checked:rows.filter(r=>r.checked).length,
  entered:rows.filter(r=>String(r.load??'').trim()||String(r.reps??'').trim()).length
});
export function setRows(log,e){
  const id=e.exerciseId;
  const saved=log.sets?.[id]||[];
  const legacy=name=>String(log[name]?.[id]??'').split('/');
  const loads=legacy('loads'),reps=legacy('reps');
  return Array.from({length:Math.max(saved.length,e.sets,loads.length,reps.length)},(_,i)=>
    saved[i]??{load:loads[i]?.trim()||'',reps:reps[i]?.trim()||'',checked:log.exerciseCompletion?.[id]===true});
}
export function applyWorkoutChange(state,change){
  check(record(change)&&change.revision===state.revision,'A newer copy exists. Reload before saving.');
  let {plan,logs}=state;
  if(change.action==='import'){
    plan=validatePlan(change.plan);
    logs={...validateLogs(change.logs),...logs};
  }else{
    check(change.action==='log'&&plan&&days(plan).some(d=>d.sessions.some(s=>s.id===change.id)),'Unknown workout.');
    validateLogs({[change.id]:change.log});
    logs={...logs,[change.id]:change.log};
  }
  const next={revision:state.revision+1,plan,logs};
  check(new TextEncoder().encode(JSON.stringify(next)).length<3000000,'Workout history exceeds 3 MB. Export a backup before continuing.');
  return next;
}
