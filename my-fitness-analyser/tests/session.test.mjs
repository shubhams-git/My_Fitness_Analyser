import test from 'node:test';
import assert from 'node:assert/strict';

test('a journal write reaches the server and invalidates only its own view', async t=>{
  const storage=()=>({getItem(key){return this[key]??null;},setItem(key,value){this[key]=value;},removeItem(key){delete this[key];}});
  t.mock.method(globalThis,'fetch',async (path,options)=>{
    if(options.method==='POST'){
      assert.equal(path,'/api/private?route=weigh-in');
      assert.equal(JSON.parse(options.body).kg,79.5);
      return Response.json({revision:2});
    }
    return Response.json({viewer:{id:'synthetic-owner'},revision:1});
  });
  Object.assign(globalThis,{location:{origin:'http://127.0.0.1'},localStorage:storage(),sessionStorage:storage(),addEventListener(){}});
  const {privateJson,refreshView,viewSnapshot}=await import('../prototypes/session.js');
  const journal='/api/journal?window=90',training='/api/training?window=90';
  await Promise.all([refreshView(journal,'journal'),refreshView(training,'training')]);
  assert.ok(viewSnapshot(journal,'journal'));
  assert.equal(Object.keys(sessionStorage).filter(key=>key.startsWith('mfa-view-v2:journal')).length,1);
  const result=await privateJson('/api/private?route=weigh-in',{method:'POST',body:JSON.stringify({kg:79.5})});
  assert.equal(result.revision,2);
  assert.equal(viewSnapshot(journal,'journal'),undefined);
  assert.ok(viewSnapshot(training,'training'));
  assert.equal(fetch.mock.callCount(),3);
});

test('sign-out cancels pending reads and clears member data before another account signs in',async t=>{
  const storage=()=>({getItem(key){return this[key]??null;},setItem(key,value){this[key]=value;},removeItem(key){delete this[key];}});
  const redirects=[];
  let cleared=false,member='first',pendingSignal;
  Object.assign(globalThis,{
    location:{origin:'https://fitness.test',replace:path=>redirects.push(path)},
    localStorage:storage(),sessionStorage:storage(),addEventListener(){},
    document:{body:{replaceChildren(){cleared=true;}}}
  });
  t.mock.method(globalThis,'fetch',async(path,{signal,method})=>{
    if(path==='/api/journal')return new Promise((resolve,reject)=>{
      pendingSignal=signal;
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
    });
    if(path.includes('route=logout')){
      assert.equal(method,'POST');
      assert.equal(pendingSignal.aborted,true);
      return Response.json({signedOut:true});
    }
    return Response.json({viewer:{id:member}});
  });
  const {logout,refreshView,clearSnapshots,viewSnapshot}=await import('../prototypes/session.js?switch-test');
  const training='/api/training';
  await refreshView(training,'training');
  localStorage.setItem('mfa-private:first','draft');
  const cancelled=assert.rejects(refreshView('/api/journal','journal'),{name:'AbortError'});
  await logout();
  await cancelled;
  assert.deepEqual(redirects,['/sign-in.html?signed-out=1']);
  assert.ok(cleared);
  assert.equal(localStorage.getItem('mfa-private:first'),null);
  assert.equal(viewSnapshot(training,'training'),undefined);
  for(const id of ['second','first']){
    clearSnapshots();
    member=id;
    const data=await refreshView(training,'training');
    assert.equal(data.viewer.id,id);
  }
});

test('automatic Garmin checks share one request and invalidate saved views only after a commit',async t=>{
  const paths=[],states=[],events=[],subscription=new AbortController();
  const timers=t.mock.timers;
  timers.enable({apis:['setTimeout']});
  Object.assign(globalThis,{dispatchEvent:event=>events.push(event.type),document:{hidden:false}});
  const navigatorDescriptor=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{onLine:true}});
  t.after(()=>Object.defineProperty(globalThis,'navigator',navigatorDescriptor));
  t.mock.method(globalThis,'fetch',async(path,options)=>{
    if(!options.method)return Response.json({viewer:{id:'first'}});
    paths.push(path);
    assert.equal(options.method,'POST');
    if(paths.length===1)return Response.json({status:'checking',more:true,retryIn:5});
    if(paths.length===2)return Response.json({status:'incomplete',imported:1,changedAt:'first-write',activityId:'saved-run',retryIn:60});
    return Response.json({status:'current',lastSuccessAt:'finished',retryIn:600});
  });
  const {observeGarmin,startGarminCheck,refreshView,viewSnapshot}=await import('../prototypes/session.js?garmin-test');
  const training='/api/training?window=90';
  await refreshView(training,'training');
  observeGarmin(state=>states.push(state),subscription.signal);
  await Promise.all([startGarminCheck(),startGarminCheck()]);
  assert.deepEqual(paths,['/api/garmin/sync?force=0']);
  assert.ok(viewSnapshot(training,'training'));
  assert.equal(startGarminCheck(),undefined);
  await startGarminCheck({force:true});
  assert.equal(states.at(-1).activityId,'saved-run');
  assert.equal(states.at(-1).status,'incomplete');
  assert.equal(viewSnapshot(training,'training'),undefined);
  assert.deepEqual(events,['mfa-garmin-saved']);
  await startGarminCheck({force:true});
  assert.equal(states.at(-1).lastSuccessAt,'finished');
  subscription.abort();
  timers.reset();
});
