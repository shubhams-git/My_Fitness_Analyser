import {CloudError} from './supabase.mjs';
import {applyWorkoutChange,validateLogs,validatePlan} from '../prototypes/workout-model.js';

const empty=()=>({revision:0,plan:null,logs:{}});
const name=n=>String(n).padStart(12,'0')+'.json';
const conflict=()=>new CloudError(409,'Another save arrived first. Reload before saving again.');
function next(state,bytes,owner){
  let body;
  try{body=JSON.parse(bytes.toString());}catch{throw new CloudError(400,'Invalid workout data.');}
  if(body?.owner!==owner)throw new CloudError(403,'Account changed. Reload your workouts.');
  if(body.revision!==state.revision)throw conflict();
  try{return applyWorkoutChange(state,body);}
  catch(error){throw new CloudError(400,error.message);}
}

// Immutable, zero-padded version names provide a compare-and-create lock.
// The private bucket grants only owner-folder SELECT and INSERT.
export async function cloudWorkouts(api,bytes){
  const owner=api.config.owner,prefix=owner+'/workouts/';
  const path='/storage/v1/object/fitness-private/'+prefix;
  const list=await api.json('/storage/v1/object/list/fitness-private',{method:'POST',
    body:{prefix,limit:1,sortBy:{column:'name',order:'desc'}}});
  let state=empty();
  if(list.length){
    const file=list[0].name;
    if(!/^\d{12}\.json$/.test(file))throw new CloudError(503,'Invalid workout snapshot.');
    state=await api.json(path+file);
    if(name(state.revision)!==file)throw new CloudError(503,'Workout history needs review.');
    validatePlan(state.plan);
    validateLogs(state.logs);
  }
  if(bytes){
    state=next(state,bytes,owner);
    const result=await api.request(path+name(state.revision),{method:'POST',headers:{'x-upsert':'false'},body:state});
    if(!result.ok){
      if(result.status===409||result.status===400&&/duplicate|already exists/i.test(await result.text()))throw conflict();
      throw new CloudError(503,'Could not save your workout. Try again.');
    }
  }
  return {...state,viewer:{id:owner}};
}

export function localWorkouts(directory){
  let queue=Promise.resolve();
  return bytes=>{
    const work=queue.then(async()=>{
      const {readFile,writeFile,mkdir,rename}=await import('node:fs/promises');
      const file=new URL('workouts.json',directory);
      let state;
      try{state=JSON.parse(await readFile(file,'utf8'));}
      catch(error){if(error.code!=='ENOENT')throw error;state=empty();}
      if(bytes){
        state=next(state,bytes,'local');
        await mkdir(directory,{recursive:true});
        const temp=new URL('workouts.tmp',directory);
        await writeFile(temp,JSON.stringify(state));
        await rename(temp,file);
      }
      return {...state,local:true};
    });
    queue=work.catch(()=>{});
    return work;
  };
}
