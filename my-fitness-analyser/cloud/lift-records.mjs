import {createHash,createHmac} from 'node:crypto';
import {days} from '../prototypes/workout-model.js';

const tokens=/^(?:\d{1,4}(?:[.,]\d{1,2})?|kg[s]?|kilo[s]?|dbs?|dumbbells?|dumbell[s]?|each|per|hand|arm|side|both|pair|barbell|bar|ez|machine|stack|plates?|bw|body|weight|bodyweight|assisted|assist|assistance|counterweight|seconds?|secs?|s|reps?|x|total|lb[s]?|[()/+.,×\-])$/i;
const clean=value=>{
  const raw=String(value??'').normalize('NFKC').trim().toLowerCase().replace(/[–—]/g,'-');
  const words=raw.match(/\d+(?:[.,]\d+)?|[a-z]+|[^\s]/g)||[];
  return words.length>18||words.some(v=>!tokens.test(v))?'?':words.join(' ').replaceAll(',','.');
};
const nums=value=>[...value.matchAll(/\d+(?:\.\d+)?/g)].map(m=>Number(m[0]));
const split=v=>String(v??'').trim().split(/\s*[/;]\s*|(?<=\d)\s*[-–—]\s*(?=\d)|(?<=\d)\s+(?=\d)/);
function sourceRows(log,e){
  const id=e.exerciseId,rows=log.sets?.[id];
  if(rows?.length)return rows.slice(0,40);
  const loads=split(log.loads?.[id]),reps=split(log.reps?.[id]);
  const done=log.exerciseCompletion?.[id]===true;
  // Older logs check whole movements. Do not manufacture extra completed sets.
  const count=Math.min(40,Math.max(loads.length,reps.length));
  const hint=loads.length>1&&/\b(db[s]?|dumbbells?|each)\b/i.test(loads.at(-1))?' db':'';
  return Array.from({length:count},(_,i)=>({load:loads[i]?loads[i]+(i<loads.length-1?hint:''):'',reps:reps[i]||'',checked:done&&Boolean(loads[i]||reps[i])}));
}
function parse(row){
  const {load,reps,unit,equipment,checked}=row;
  const values=nums(load),counts=nums(reps);
  let kg=values.length===1&&values[0]<=600&&!/\blbs?\b|[+/\-]/.test(load)?values[0]:null;
  let kind='unknown';
  if(/\b(bw|body ?weight)\b/.test(load)&&values.length===0)kind='bodyweight';
  else if(kg!=null){
    if(/\bassist(ed|ance)?\b/.test(load)||equipment==='assistance')kind='assistance';
    else if(/\b(total|both)\b/.test(load))kind='external';
    else if(/\b(dbs?|dumbbells?|dumbells?|each|hand)\b/.test(load)||equipment==='dumbbell')kind='per-hand';
    else if(!/\b(pair|plates?|side)\b/.test(load))kind='external';
  }
  if(kind==='unknown')kg=null;
  const count=counts.length===1&&Number.isInteger(counts[0])&&counts[0]>0&&counts[0]<=3600&&!/[+\-/]/.test(reps)?counts[0]:null;
  const seconds=unit==='seconds'||/\b(s|secs?|seconds?)\b/.test(reps);
  return {kind,kg,checked,reps:seconds?null:count,seconds:seconds?count:null};
}
export function buildLifts({plan,logs}){
  if(!plan)return [];
  const results=[];
  for(const d of days(plan))for(const s of d.sessions){
    const log=logs[s.id];
    if(!log||s.type!=='strength')continue;
    const exercises=[],input=[];
    for(const e of plan.templates[s.templateId].exercises){
      const x=plan.exercises[e.exerciseId],unit=/sec/i.test(e.reps)?'seconds':'reps';
      const equipment=/assisted pull/i.test(x.name)?'assistance':/dumbbell/i.test(x.name)?'dumbbell':'unspecified';
      const rows=sourceRows(log,e).map(r=>({load:clean(r.load),reps:clean(r.reps),checked:r.checked===true,unit,equipment}));
      if(!rows.some(r=>r.checked||r.load||r.reps))continue;
      input.push(...rows);
      exercises.push({id:e.exerciseId,sets:rows.map(parse)});
    }
    if(!input.length)continue;
    const value={exercises};
    const hash=createHash('sha256').update(JSON.stringify([2,input,value])).digest('hex');
    results.push({id:s.id,hash,input,value});
  }
  return results;
}
export function signLift(key,owner,id,hash,input){
  return createHmac('sha256',key).update(JSON.stringify(['lift-v2',owner,id,hash,input.map(r=>[r.load,r.reps,r.checked,r.unit,r.equipment,r.movement,r.previousKind])])).digest('hex');
}
export const liftKey=env=>env.GARMIN_CREDENTIAL_ENCRYPTION_KEY||env.OPENROUTER_API_KEY;
export const rpc=(api,name,body={})=>api.json('/rest/v1/rpc/'+name,{method:'POST',body});

export function unresolvedLiftRows(value,input){
  return value.exercises.flatMap(exercise=>exercise.sets).flatMap((set,index)=>{
    const row=input[index];
    if(!set.checked||!row?.load)return [];
    const peers=input.filter(peer=>peer.movement===row.movement);
    const evidence=peers.some(peer=>/\b(dbs?|dumbbells?|each hand)\b/.test(peer.load))&&
      !peers.some(peer=>/\b(total|both|barbell|machine)\b/.test(peer.load));
    const unresolved=set.kind==='unknown'&&/\b(db[s]?|dumbbells?|each|hand)\b/.test(row.load)&&
      !/[+\-/]/.test(row.load)&&nums(row.load).length===2&&/(?:^|\s)[x×]\s*2$|^2\s*[x×]/.test(row.load);
    const ambiguous=set.kind==='external'&&/^\d+(?:\.\d+)?(?: kg)?$/.test(row.load)&&evidence;
    return unresolved||ambiguous?[{index:index+1,load:row.load,equipment:row.equipment,peerPerHand:evidence,previousKind:row.previousKind}]:[];
  });
}

export async function queueLifts(api,state,env=process.env){
  if(!state.plan)return {pending:0};
  const rows=buildLifts(state);
  if(!rows.length)return {pending:0};
  const key=liftKey(env);
  const manifest=await rpc(api,'lift_manifest');
  const entries=[],prior=new Map();
  for(const r of rows){
    const [digest,status]=manifest.records[r.id]??[];
    if(digest===r.hash&&(status!=='parsed'||!key||!manifest.sharing)){
      if(status==='reviewed')for(const e of r.value.exercises){
        const kinds=new Set(e.sets.filter(s=>s.checked&&s.kind!=='unknown').map(s=>s.kind));
        if(kinds.size===1)prior.set(e.id,[...kinds][0]);
      }
      continue;
    }
    // Carry only the last consistent unit for this movement. No old set text, IDs or notes.
    let index=0;
    const input=manifest.sharing&&key&&r.input.length<=100&&r.input.some(t=>t.load||t.reps)?
      r.value.exercises.flatMap((e,movement)=>e.sets.map(()=>({...r.input[index++],movement,previousKind:prior.get(e.id)??null}))):null;
    entries.push({...r,input,signature:input?signLift(key,api.config.owner,r.id,r.hash,input):null});
  }
  if(!entries.length)return {changed:0,pending:manifest.pending};
  return rpc(api,'sync_lift_records',{entries,source_revision:state.revision});
}

// Use the model to classify notation. Measurements must be literal numbers in the same row.
export function reconcile(value,input,output){
  if(!Array.isArray(output?.rows)||output.rows.length!==input.length)throw Error('Incomplete extraction');
  const result=structuredClone(value);
  let i=0;
  for(const x of result.exercises)for(const set of x.sets){
    const {load}=input[i],pick=output.rows[i++];
    if(!pick||pick.index!==i||!['external','per-hand','bodyweight','assistance','unknown'].includes(pick.kind))throw Error('Invalid extraction');
    if(!load||load==='?'||/\blbs?\b/.test(load))continue;
    if(set.kind==='external'&&/^\d+(?:\.\d+)?(?: kg)?$/.test(load)&&pick.kind==='per-hand'){
      // Require an explicit nearby marker, even when the prior log used dumbbells.
      const here=input[i-1],peers=input.filter(t=>t.movement===here.movement);
      if(peers.some(t=>/\b(dbs?|dumbbells?|each hand)\b/.test(t.load))&&
         !peers.some(t=>/\b(total|both|barbell|machine)\b/.test(t.load)))set.kind='per-hand';
    }
    if(set.kind!=='unknown')continue;
    if(pick.kind==='per-hand'&&/\b(db[s]?|dumbbells?|each|hand)\b/.test(load)&&!/[+\-/]/.test(load)){
      const values=nums(load);
      if(values.length===2&&/(?:^|\s)[x×]\s*2$|^2\s*[x×]/.test(load)&&values.includes(2)){
        const kg=values.find(v=>v!==2)??2;
        if(kg>0&&kg<=200){set.kg=kg;set.kind='per-hand';}
      }
    }
  }
  return result;
}
