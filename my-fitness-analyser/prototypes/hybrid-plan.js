import {days,setRows,setProgress} from './workout-model.js';
import {shiftDay,weekStart,goalAt} from './goal-model.js';

export function scheduleRows(plan,logs={},sessions=[],anchor){
  if(!plan)return [];
  const used=new Set(Object.values(logs).map(l=>l?.activityId).filter(Boolean));
  const watch=sessions.filter(s=>s.run&&s.sourceKind!=='screenshot'&&!used.has(s.id));
  return days(plan).flatMap(day=>day.sessions.map(s=>{
    const log=logs[s.id],date=day.date;
    const moves=s.type==='strength'?plan.templates[s.templateId].exercises:[];
    const plannedSets=moves.reduce((n,e)=>n+e.sets,0);
    const checked=log?setProgress(moves.flatMap(e=>setRows(log,e))).checked:0;
    let activityId=log?.activityId??null;
    if(s.type==='run'&&!activityId&&!log?.done){
      const candidates=watch.filter(a=>a.date===date&&!used.has(a.id));
      if(candidates.length===1&&day.sessions.filter(t=>t.type==='run'&&!logs[t.id]?.activityId&&!logs[t.id]?.done).length===1){
        activityId=candidates[0].id;used.add(activityId);
      }
    }
    const status=s.type==='rest'?'rest':log?.done?(checked<plannedSets?'partial':'done'):
      log?'partial':activityId?'recorded':date<anchor?'unlogged':'planned';
    return {date,id:s.id,title:s.title,type:s.type,optional:!!s.optional,distanceKm:s.distanceKm,
      minutes:s.minutes,plannedSets,checked,activityId,status};
  }));
}

export function makeContext({plan,logs={}},{anchor,goalVersions=[],event},db={}){
  const monday=weekStart(anchor),end=shiftDay(monday,6);
  const eventDay=event?.date>=anchor?event.date:null;
  const race=plan?.goals?.filter(g=>g.date>=anchor&&g.distanceKm>=20&&!/placeholder|unconfirmed/i.test(g.label))
    .sort((a,b)=>a.date.localeCompare(b.date))[0];
  const date=eventDay||race?.date;
  const blockStart=date&&Number.isFinite(Date.parse(date))?shiftDay(weekStart(date),-77):null;
  const phase=!plan||blockStart&&anchor>=blockStart?'running':'hybrid';
  const priorities=phase==='running'?['continuous-endurance','strength-maintenance','recovery']:
    /physique|hybrid/i.test(plan.meta.name+' '+plan.meta.subtitle)?
    ['body-composition','core','leg-strength','shoulders-and-back','aerobic-base','arms']:['strength-maintenance','aerobic-base','recovery'];
  const runs=plan?days(plan).filter(d=>d.date>=monday&&d.date<=end).flatMap(d=>d.sessions.filter(s=>s.type==='run')):[];
  const metres=optional=>runs.reduce((n,s)=>n+(!!s.optional===optional?Math.round(s.distanceKm*1000):0),0);
  const planTargetM=metres(false),optionalM=metres(true);
  const kind='weekly-distance',active=goalAt(goalVersions,kind,monday);
  // Keep intentional pauses and dated overrides. Earlier standing targets yield to a new plan.
  const prior=active?.target!=null&&Date.parse(active.createdAt)<Date.parse(db.firstPlan)
    &&active.effectiveFrom<=db.firstPlan.slice(0,10);
  const followingPlan=planTargetM>0&&(!active||prior||active.revision<=db.followThrough);
  const goal={kind,target:planTargetM,optionalM,effectiveFrom:monday,revision:(active?.revision??0)+1,
    source:'stride',deadline:null,distanceM:null};
  return {plan,logs,phase,blockStart,priorities,weekStart:monday,planTargetM,optionalM,followingPlan,
    goalVersions:followingPlan?[...goalVersions,goal]:goalVersions};
}
