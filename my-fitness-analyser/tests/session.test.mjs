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

test('Garmin sync follows hosted batches and keeps the result of a partial save',async t=>{
  const paths=[],progress=[];
  t.mock.method(globalThis,'fetch',async(path,options)=>{
    paths.push(path);
    assert.equal(options.method,'POST');
    if(paths.length===1)return Response.json({imported:1,failed:1,nextOffset:4,activityId:'saved-run',
      errors:[{message:'Garmin original still unavailable.'}]});
    return Response.json({imported:2,complete:false});
  });
  const {syncGarmin,garminSyncMessage}=await import('../prototypes/session.js?garmin-test');
  const result=await syncGarmin({onProgress:batch=>progress.push(batch.imported)});
  assert.deepEqual(paths,['/api/garmin/sync','/api/garmin/sync?cursor=4&partial=1']);
  assert.deepEqual(progress,[1]);
  assert.equal(result.imported,3);
  assert.equal(result.activityId,'saved-run');
  assert.equal(garminSyncMessage(result),'3 added · 0 updated. Garmin original still unavailable.');
});
