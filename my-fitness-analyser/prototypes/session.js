const prefix='mfa-view-v2:';
const sessionKey='mfa-view-session-changed';
const endedKey='mfa-session-ended';
const logoutUrl='/api/private?route=logout';
const maxAge=30*60*1000;
const freshFor=45*1000;
const maxEntries=12;
const isToday=url=>url.startsWith('/api/training?')&&new URLSearchParams(url.split('?')[1]).get('view')==='today';
const snapshots=new Map(),requests=new Map(),mutations=new Map();
let generation=0,identity;
let sessionRequests=new AbortController();
let signingOut=false;

function sessionVersion(){
  try{return [localStorage.getItem(sessionKey),localStorage.getItem(endedKey)].join(':');}catch{return null;}
}

export function clearSnapshots(){
  generation++;
  snapshots.clear();
  requests.clear();
  mutations.clear();
  identity=undefined;
  try{
    for(const key of Object.keys(sessionStorage)){
      if(key.startsWith(prefix)||key.startsWith('mfa-view-v1:'))sessionStorage.removeItem(key);
    }
  }catch{}
}

function invalidate(tags){
  for(const tag of tags)mutations.set(tag,(mutations.get(tag)||0)+1);
  for(const [url,entry] of snapshots){
    if(tags.includes(entry.tag))snapshots.delete(url);
  }
  for(const [url,request] of requests){
    if(tags.includes(request.tag))requests.delete(url);
  }
  try{
    for(const key of Object.keys(sessionStorage)){
      if(tags.some(tag=>key.startsWith(prefix+tag+':')))sessionStorage.removeItem(key);
    }
  }catch{}
}

export function invalidateFor(url){
  const {pathname,searchParams}=new URL(url,location.origin);
  const route=searchParams.get('route');
  if(['password','logout','login'].includes(route)){clearSnapshots();return;}
  if(['ai-consent','ai-review','weight-ai','weight-ai-consent','mass-preview'].includes(route)||pathname==='/api/mass/preview')return;
  if(route==='screenshots'){invalidate(['account']);return;}
  if(route==='garmin-connection'){invalidate(['account','training','activity','journal']);return;}
  if(pathname==='/api/garmin/sync'){invalidate(['training','activity','journal']);return;}
  if(route==='weigh-in'){invalidate(['journal']);return;}
  if(route==='strength-entry'||pathname==='/api/mass/commit'){invalidate(['journal','training']);return;}
  if(route==='workouts'){invalidate(['workouts','training']);return;}
  if(route==='coaching-input'){invalidate(['training']);return;}
  if(route==='goals'){invalidate(['training','journal']);return;}
  if(route==='zones'){invalidate(['training','activity']);return;}
  invalidate(['training','activity']);
}

export function viewSnapshot(url,tag){
  const session=sessionVersion();
  let entry=snapshots.get(url);
  if(!entry&&session!==null){
    try{entry=JSON.parse(sessionStorage.getItem(prefix+tag+':'+url));}catch{}
  }
  if(!entry||entry.tag!==tag||entry.session!==session||Date.now()-entry.at>(isToday(url)?5*60*1000:maxAge)||
     (identity&&entry.owner&&entry.owner!==identity))return;
  return {...entry,fresh:Date.now()-entry.at<(isToday(url)?15000:freshFor)};
}

export function refreshView(url,tag,{force=false,priority='auto'}={}){
  if(!force&&requests.has(url))return requests.get(url).promise;
  const epoch=generation,version=mutations.get(tag),session=sessionVersion();
  const request={tag};
  request.promise=privateJson(url,{priority}).then(value=>{
    if(epoch!==generation||session!==sessionVersion()||version!==mutations.get(tag)||requests.get(url)!==request){
      throw new DOMException('The data was superseded.','AbortError');
    }
    const owner=value.viewer?.id||value.user?.id;
    if(owner){
      if(identity&&identity!==owner){
        clearSnapshots();
        location.reload();
        throw new DOMException('The signed-in account changed.','AbortError');
      }
      identity=owner;
    }else if(!value.local&&!value.localLibrary&&tag!=='activity')return value;
    const entry={at:Date.now(),session,owner,tag,value};
    snapshots.delete(url);
    snapshots.set(url,entry);
    if(snapshots.size>maxEntries)snapshots.delete(snapshots.keys().next().value);
    // Keep GPS streams and check-in notes in memory only.
    if(owner&&session!==null&&tag!=='activity'&&tag!=='workouts'){
      try{
        const keys=Object.keys(sessionStorage).filter(key=>key.startsWith(prefix));
        const key=prefix+tag+':'+url;
        if(!keys.includes(key)&&keys.length>=maxEntries)sessionStorage.removeItem(keys[0]);
        sessionStorage.setItem(key,JSON.stringify(entry));
      }catch{}
    }
    return value;
  }).finally(()=>{if(requests.get(url)===request)requests.delete(url);});
  requests.set(url,request);
  return request.promise;
}

export function signInPath(){
  return '/sign-in.html?next='+encodeURIComponent(location.pathname+location.search+location.hash);
}

export async function privateResponse(url,options={}){
  if(signingOut&&url!==logoutUrl)throw new DOMException('Sign-out is in progress.','AbortError');
  const write=options.method&&options.method!=='GET';
  // A Garmin check usually only reads the provider. Publish cache changes from
  // the committed checkpoint, so a cooldown or another tab's lease is cheap.
  const invalidateWrite=write&&!url.startsWith('/api/garmin/sync?')&&!url.includes('route=lift-sync');
  if(invalidateWrite)invalidateFor(url);
  const session=sessionVersion(),epoch=generation;
  const signal=options.signal?AbortSignal.any([options.signal,sessionRequests.signal]):sessionRequests.signal;
  const response=await fetch(url,{cache:'no-store',...options,signal});
  if(epoch!==generation||session!==sessionVersion())throw new DOMException('The session changed.','AbortError');
  if(response.ok&&invalidateWrite)invalidateFor(url);
  if(response.status===401||response.status===403&&!write){
    clearSnapshots();
    if(response.status===401){
      document.querySelector('#route-outlet')?.replaceChildren();
      location.replace(signInPath());
    }
  }
  if(response.status===401)throw new Error('Sign in to continue.');
  return response;
}

export async function privateJson(url,options){
  const response=await privateResponse(url,options);
  let result;
  try{result=await response.json();}catch{throw new Error('The connection could not complete. Try again.');}
  if(!response.ok){
    const error=new Error(result.error||result.errors?.[0]?.message||'The request could not finish.');
    error.status=response.status;
    throw error;
  }
  return result;
}

const garminEvents=new EventTarget();
let garminState,garminEnabled=false,garminRequest,garminTimer,garminDue=0;

export function observeGarmin(callback,signal){
  garminEvents.addEventListener('state',event=>callback(event.detail),{signal});
  if(garminState)callback(garminState);
}

function publishGarmin(state){
  garminState=state;
  garminEvents.dispatchEvent(new CustomEvent('state',{detail:state}));
}

export function startGarminCheck({force=false}={}){
  garminEnabled=true;
  if(garminRequest){
    const signal=sessionRequests.signal;
    return force?garminRequest.then(()=>{if(!signal.aborted)return startGarminCheck({force:true});}):garminRequest;
  }
  if(document.hidden||signingOut||(!force&&Date.now()<garminDue))return;
  clearTimeout(garminTimer);
  if(!navigator.onLine){
    publishGarmin({...garminState,status:'offline'});
    return;
  }
  // Posting creates one member job. Polls are observers only, never the
  // engine for the next batch. The database dispatches every continuation.
  const observe=!force&&garminState?.pending===true&&garminState.status==='checking';
  if(!observe)publishGarmin({...garminState,status:'checking',phase:'starting'});
  const signal=sessionRequests.signal;
  const path='/api/garmin/sync?force='+Number(force)+(observe?'&observe=1':'');
  garminRequest=privateJson(path,{method:'POST',signal,keepalive:true}).then(next=>{
    const changed=next.changedAt&&next.changedAt!==garminState?.changedAt;
    if(changed)invalidateFor('/api/garmin/sync');
    publishGarmin(next);
    if(changed)dispatchEvent(new Event('mfa-garmin-saved'));
    if(next.status==='disconnected')garminEnabled=false;
    return Math.max(1,next.retryIn??60)*1000;
  }).catch(error=>{
    if(signal.aborted||error.name==='AbortError')return;
    if(error.status===409){
      garminEnabled=false;
      publishGarmin({status:'disconnected'});
      return;
    }
    publishGarmin({...garminState,status:navigator.onLine?'unavailable':'offline'});
    return 60000;
  }).then(delay=>{
    if(signal.aborted||delay===undefined||!garminEnabled)return;
    garminDue=Date.now()+delay;
    garminTimer=setTimeout(()=>startGarminCheck(),delay);
  }).finally(()=>{garminRequest=null;});
  return garminRequest;
}

export function resumeGarmin(){
  if(garminState?.status==='offline'&&navigator.onLine||garminState?.pending&&!document.hidden)garminDue=0;
  if(garminEnabled)startGarminCheck();
}

export async function logout(){
  // Stop outstanding refreshes before revoking the browser's current session.
  signingOut=true;
  clearTimeout(garminTimer);
  garminDue=0;
  sessionRequests.abort();
  sessionRequests=new AbortController();
  try{await privateJson(logoutUrl,{method:'POST'});}
  catch(error){signingOut=false;setTimeout(resumeGarmin,0);throw error;}
  garminEnabled=false;
  garminState=undefined;
  signingOut=false;
  try{
    for(const key of Object.keys(localStorage)){
      if(key.startsWith('mfa-private:')||key.startsWith('mfa-prototype:'))localStorage.removeItem(key);
    }
    localStorage.setItem(endedKey,String(Date.now()));
  }catch{}
  document.body.replaceChildren();
  location.replace('/sign-in.html?signed-out=1');
}

addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
addEventListener('pagehide',()=>document.querySelector('#route-outlet')?.replaceChildren());
addEventListener('storage',event=>{
  if(event.key!==sessionKey&&event.key!==endedKey&&event.key!==null)return;
  sessionRequests.abort();
  clearSnapshots();
  document.body.replaceChildren();
  if(event.key===endedKey)location.replace('/sign-in.html?signed-out=1');
  else location.reload();
});
