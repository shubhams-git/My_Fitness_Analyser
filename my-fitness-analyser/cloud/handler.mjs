import {CloudGoals} from './goals.mjs';
import { CloudZones } from './zones.mjs';
import { randomUUID,createHash } from 'node:crypto';
import { CloudLibrary,CloudError,cloudConfig } from './supabase.mjs';
import { acceptInvitation,authOptions,authorize,finishAuth,register,requireOrigin,signIn,signOut,startOAuth } from './auth.mjs';
import { GarminCredentials } from './garmin-credentials.mjs';
import { GarminSync } from '../prototypes/garmin.mjs';
import { trainingDataset } from '../prototypes/training-data.mjs';
import { activityKind, garminTrainingKind, RUN_INTENTS } from '../prototypes/activity-kind.js';
import { CloudJournal,journalProjection,localDay } from './journal.mjs';
import { WeightIntelligence } from './weight-intelligence.mjs';
import { TrainingIntelligence,recentStrength } from './intelligence.mjs';
import { projectActivities } from './activities.mjs';
import { RecordedAnalysis } from './openrouter-analysis.mjs';

export async function readBody(request,limit=3.5*1024*1024){
  if(request.body!==undefined){const bytes=Buffer.isBuffer(request.body)?request.body:Buffer.from(typeof request.body==='string'?request.body:JSON.stringify(request.body));if(bytes.length>limit)throw new CloudError(413,'Choose a file smaller than 3.5 MB.');return bytes;}
  let size=0;const parts=[];for await(const chunk of request){size+=chunk.length;if(size>limit)throw new CloudError(413,'Choose a file smaller than 3.5 MB.');parts.push(Buffer.from(chunk));}return Buffer.concat(parts);
}
export async function privateHandler(request,response,route,{configReader=cloudConfig,auth=authorize,libraryFactory=api=>new CloudLibrary(api),env=process.env,analysisFetcher=fetch}={}){
  const started=performance.now();
  let authTime;
  const send=(status,value)=>{const body=JSON.stringify(value);if(Buffer.byteLength(body)>4000000)throw new CloudError(413,'This library exceeds the current online alpha size limit. Your data is preserved.');response.statusCode=status;response.setHeader('Content-Type','application/json');response.setHeader('Server-Timing',authTime===undefined?'app;dur='+Math.round(performance.now()-started):'auth;dur='+authTime+', view;dur='+Math.max(0,Math.round(performance.now()-started-authTime)));response.end(body);};
  response.setHeader('Cache-Control','private, no-store');response.setHeader('Referrer-Policy','no-referrer');response.setHeader('X-Content-Type-Options','nosniff');response.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'");
  try{
    if(env.FITNESS_CLOUD_ENABLED!=='1'&&!env.VERCEL)throw new CloudError(503,'Private hosting is not enabled. Use the local app.');
    const config=configReader(env);
    if(route==='auth-options'&&request.method==='GET'){send(200,await authOptions(config));return;}
    if(config.memberAccounts){
      if(route==='accept-invite'&&request.method==='POST'){
        await acceptInvitation(request,response,config,JSON.parse((await readBody(request,4096)).toString()));
        send(200,{signedIn:true});return;
      }
      if(route==='register'&&request.method==='POST'){
        await register(request,response,config,JSON.parse((await readBody(request,16384)).toString()));
        send(200,{confirmationRequired:true});return;
      }
      if(route==='oauth'&&request.method==='POST'){
        const body=JSON.parse((await readBody(request,4096)).toString());
        send(200,{url:startOAuth(request,response,config,body?.provider)});return;
      }
      if(route==='auth-callback'&&request.method==='GET'){
        response.statusCode=303;response.setHeader('Location',await finishAuth(request,response,config));response.end();return;
      }
    }
    if(route==='login'&&request.method==='POST'){await signIn(request,response,config,JSON.parse((await readBody(request,16384)).toString()));send(200,{signedIn:true});return;}
    if(route==='logout'&&request.method==='POST'){await signOut(request,response,config);send(200,{signedOut:true});return;}
    const trainingParams=route==='training'&&request.method==='GET'?new URL(request.url||'/api/training','http://localhost').searchParams:null;
    const lightTraining=['today','sessions'].includes(trainingParams?.get('view'));
    const api=await auth(request,response,config,{retryReads:route==='training',trainingSnapshot:lightTraining}),library=libraryFactory(api);
    authTime=Math.round(performance.now()-started);
    if(request.method==='POST')requireOrigin(request,config);
    const credentials=config.memberAccounts?new GarminCredentials(api,env.GARMIN_CREDENTIAL_ENCRYPTION_KEY):null;
    if(credentials&&route==='garmin-connection'&&request.method==='POST'){
      const body=JSON.parse((await readBody(request,8192)).toString());
      await credentials.save(body?.key);send(200,{configured:true});return;
    }
    const garminConfigured=credentials&&!lightTraining&&['profile','data','training','journal'].includes(route)
      ?await credentials.configured():false;
    if(credentials&&!lightTraining&&!garminConfigured&&['data','training','journal'].includes(route))
      throw new CloudError(428,'Connect Garmin in Account to finish setting up your record.');
    if(route==='goals'&&['GET','POST'].includes(request.method)){const goals=new CloudGoals(api);send(200,request.method==='GET'?await goals.snapshot():await goals.save(JSON.parse((await readBody(request,8192)).toString())));return;}
    if(route==='zones'&&['GET','POST'].includes(request.method)){const zones=new CloudZones(api);send(200,request.method==='GET'?await zones.snapshot():await zones.save(JSON.parse((await readBody(request,8192)).toString())));return;}
    if(route==='coaching-input'&&request.method==='POST'){
      const input=JSON.parse((await readBody(request,4096)).toString())||{};
      if(input.action==='event'){
        const event=input.event;
        const name=typeof event?.name==='string'?event.name.trim():'';
        if(name.length>80||/[<>\r\n]/.test(name))throw new CloudError(400,'Use a single event name of up to 80 characters.');
        if(event!==null&&(!/^\d{4}-\d{2}-\d{2}$/.test(event?.date||'')||
          !Number.isFinite(Date.parse(event.date))||new Date(event.date).toISOString().slice(0,10)!==event.date||
          !Number.isInteger(event.distanceM)||event.distanceM<100||event.distanceM>500000))
          throw new CloudError(400,'Enter an event date and a distance from 0.1 to 500 km.');
        await library.mutate(data=>{
          data.coachingPreferences={...data.coachingPreferences,event:event&&{date:event.date,distanceM:event.distanceM,...(name?{name}:{})}};
        });
      }else if(input.action==='hr-source'){
        if(![null,'wrist','chest strap','mixed'].includes(input.source))
          throw new CloudError(400,'Choose a heart-rate source from the list.');
        await library.mutate(data=>{
          data.coachingPreferences={...data.coachingPreferences,hrSource:input.source};
        });
      }else if(input.action==='intent'||input.action==='checkin'){
        const data=await library.read();
        const id=input.id;
        if(typeof id!=='string'||!Object.hasOwn(data.activities,id))throw new CloudError(404,'Activity was not found.');
        if(input.action==='intent'){
          if(garminTrainingKind(data.activities[id])!=='run')throw new CloudError(400,'Choose a Garmin-recorded run.');
          if(input.intent!==null&&!Object.hasOwn(RUN_INTENTS,input.intent))throw new CloudError(400,'Choose a running intent.');
          await library.mutate(state=>{
            const prefs=state.coachingPreferences??={};
            const intents=prefs.intents??={};
            if(input.intent===null)delete intents[id];
            else Object.defineProperty(intents,id,{value:input.intent,enumerable:true,writable:true,configurable:true});
          });
        }else{
          const current=data.feedback[id];
          if(Number(current?.revision??0)!==input.revision)throw new CloudError(409,'Your check-in changed. Reload and try again.');
          const {breathing,finish,discomfort,effort}=input.answers??{};
          try{
            await library.save(id,{...current,revision:input.revision,answers:{breathing,finish,discomfort,effort},location:input.location},[id]);
          }catch(error){
            if(error instanceof CloudError)throw error;
            throw new CloudError(400,error.message);
          }
        }
      }else throw new CloudError(400,'Choose a coaching setting to update.');
      send(200,{saved:true});return;
    }
    if(['weight-ai','weight-ai-consent','ai-consent','ai-review'].includes(route)&&['GET','POST'].includes(request.method)){
      const kind=route.startsWith('weight-')?'weight':'training';
      const engine=kind==='weight'?new WeightIntelligence(api,{env}):new TrainingIntelligence(api,library,{env,wholeTraining:true,durable:true,decisionEvidence:true});
      const analysis=new RecordedAnalysis(api,kind,()=>engine.context(),{env,fetcher:analysisFetcher});
      const params=new URL(request.url,'https://app.invalid').searchParams;
      if(route.endsWith('-consent')){
        send(200,request.method==='GET'?await analysis.preference():await analysis.setPreference(JSON.parse((await readBody(request,4096)).toString())));
      }else if(request.method==='POST'&&params.get('enrich')==='1'){
        const body=JSON.parse((await readBody(request,4096)).toString());
        send(200,await analysis.enhance(body.evidenceHash));
      }else{
        const state=await analysis.status({summary:params.get('view')==='job',settings:params.get('view')==='settings'});
        send(200,kind==='weight'&&request.method==='POST'?{...state.review,canEnhance:state.canEnhance}:state);
      }
      return;
    }
    if(route==='password'&&request.method==='POST'){
      const body=JSON.parse((await readBody(request,4096)).toString());
      if(typeof body.password!=='string'||body.password.length<12||body.password.length>1024)throw new CloudError(400,'Use at least 12 characters for your new password.');
      const result=await api.request('/auth/v1/user',{method:'PUT',body:{password:body.password}});
      if(!result.ok)throw new CloudError(400,'The password could not be updated. Try a different password or sign in again.');
      send(200,{updated:true});return;
    }
    if(route==='screenshots'&&request.method==='POST'){
      const provider=request.headers['x-source-provider'],batch=request.headers['x-import-batch'];
      if(!['nike-run-club','strava'].includes(provider)||!/^[0-9a-f-]{36}$/i.test(batch||''))throw new CloudError(400,'Choose NRC or Strava for this import.');
      const bytes=await readBody(request),jpeg=bytes[0]===255&&bytes[1]===216&&bytes[2]===255,png=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
      if(!jpeg&&!png)throw new CloudError(400,'Choose original JPG or PNG screenshots.');
      const hash=createHash('sha256').update(bytes).digest('hex'),key=`${api.config.owner}/submissions/${hash}.${jpeg?'jpg':'png'}`,path='/storage/v1/object/fitness-private/'+key;
      const upload=await api.request(path,{method:'POST',body:bytes,headers:{'Content-Type':jpeg?'image/jpeg':'image/png','x-upsert':'false'}});
      if(!upload.ok){const existing=await api.request(path);if(!existing.ok||createHash('sha256').update(Buffer.from(await existing.arrayBuffer())).digest('hex')!==hash)throw new CloudError(503,'This screenshot could not be saved. Please retry.');}
      let name;try{name=decodeURIComponent(request.headers['x-original-name']||'Screenshot');}catch{name='Screenshot';}
      const saved=await api.request('/rest/v1/screenshot_submissions?on_conflict=owner_id,provider,sha256',{method:'POST',headers:{Prefer:'resolution=ignore-duplicates'},body:{owner_id:api.config.owner,batch_id:batch,provider,sha256:hash,original_name:name.slice(0,200),object_key:key,byte_length:bytes.length}});
      if(!saved.ok)throw new CloudError(503,'The image is preserved, but its review request needs a retry.');
      send(200,{saved:true,status:'pending_review'});return;
    }
    if(route==='profile'&&request.method==='GET'){
      const [profiles,submissions]=await Promise.all([
        api.json(`/rest/v1/fitness_profiles?owner_id=eq.${api.config.owner}&select=display_name`),
        api.json(`/rest/v1/screenshot_submissions?owner_id=eq.${api.config.owner}&select=id,provider,original_name,status,created_at&order=created_at.desc&limit=50`)
      ]);
      send(200,{user:{...api.user,displayName:profiles[0]?.display_name||api.user.displayName||'Athlete'},garmin:{configured:garminConfigured,connectable:Boolean(credentials)},submissions,historyFrom:'2026-07-01'});return;
    }
    if(route==='journal'&&request.method==='GET'){const [snapshot,goalVersions]=await Promise.all([new CloudJournal(api).snapshot(),new CloudGoals(api).versions()]);send(200,{...journalProjection(snapshot,{window:new URL(request.url,'http://localhost').searchParams.get('window')||'90',goalVersions}),local:false,cloud:true,viewer:api.user});return;}
    if(route==='weigh-in'&&request.method==='POST'){send(200,await new CloudJournal(api).save(JSON.parse((await readBody(request,8192)).toString())));return;}
    if(route==='strength-entry'&&request.method==='POST'){send(200,await new CloudJournal(api).saveStrength(JSON.parse((await readBody(request,8192)).toString())));return;}
    if(route==='mass-preview'&&request.method==='POST'){send(200,await new CloudJournal(api).preview(await readBody(request)));return;}
    if(route==='mass-commit'&&request.method==='POST'){send(200,await new CloudJournal(api).commit(await readBody(request),{head:Number(request.headers['x-journal-revision']),hash:request.headers['x-import-hash'],confirmSameDay:request.headers['x-confirm-same-day']==='1'}));return;}
    if(lightTraining){
      const snapshot=api.trainingSnapshot??await api.json('/rest/v1/rpc/training_light_snapshot');
      if(!snapshot)throw new CloudError(403,'Use the verified email address on your invitation.');
      if(credentials&&!snapshot.garminConfigured)throw new CloudError(428,'Connect Garmin in Account to finish setting up your record.');

      const legacy=snapshot.legacy??{};
      const activities={...legacy.activities},feedback={...legacy.feedback};
      const rows=snapshot.canonical;
      const canonical=projectActivities(rows,rows.map(row=>({id:row.selected_source_id,
        source_account_id:row.selected_source_id,revision_sha256:row.sourceHash})),
        rows.map(row=>({id:row.selected_source_id,provider:row.provider})),[]);
      for(const activity of canonical){
        for(const alias of activity.legacyAliases){
          feedback[activity.id]??=feedback[alias];
          delete activities[alias];
        }
        activities[activity.id]=activity;
      }
      for(const row of rows)if(row.complete!==null)feedback[row.id]={complete:row.complete};
      const timezone=snapshot.timezone||'Australia/Sydney',anchor=localDay(timezone);
      const start=new Date(Date.parse(anchor)-13*86400000).toISOString().slice(0,10);
      const manual=snapshot.manualDays.filter(day=>day>=start&&day<=anchor),manualDays=new Set(manual);
      const strength=[...manual,...snapshot.importedDays.filter(day=>day>=start&&day<=anchor&&!manualDays.has(day))];
      const dataset=trainingDataset(Object.values(activities),feedback,{window:trainingParams.get('window')==='all'?'all':'90',
        anchor,goalVersions:snapshot.goals,garminGoals:true,light:true});
      const today=trainingParams.get('view')==='today';
      const latestSession=dataset.sessions.find(session=>session.run)??dataset.sessions[0]??null;
      send(200,{...dataset,sessions:today?dataset.sessions.slice(0,4):dataset.sessions,latestSession,
        journalStrength:{sessions:strength.length,days:new Set(strength).size},timezone,lastSync:legacy.lastSync??null,
        local:false,cloud:true,viewer:{id:api.user.id},garminConfigured:Boolean(credentials&&snapshot.garminConfigured)});return;
    }
    if(route==='training'&&request.method==='GET'){
      const profile=api.json(`/rest/v1/fitness_profiles?owner_id=eq.${api.config.owner}&select=timezone`);
      const [data,profiles,goalVersions,zoneVersions,strength]=await Promise.all([library.read(),profile,new CloudGoals(api).versions(),new CloudZones(api).versions(),
        profile.then(rows=>recentStrength(api,localDay(rows[0]?.timezone||'Australia/Sydney'))).catch(()=>null)]);
      const timezone=profiles[0]?.timezone||'Australia/Sydney',anchor=localDay(timezone);
      const dataset=trainingDataset(Object.values(data.activities),data.feedback,{goalVersions,zoneVersions,
        window:new URL(request.url,'http://localhost').searchParams.get('window')==='all'?'all':'90',garminGoals:true,anchor});
      send(200,{...dataset,journalStrength:strength&&{sessions:strength.length,days:new Set(strength.map(s=>s.date_key)).size},
        timezone,lastSync:data.garminSync?.lastSuccessAt||null,local:false,cloud:true,viewer:api.user,garminConfigured});return;
    }
    if(route==='data'&&request.method==='GET'){
      const params=new URL(request.url,'http://localhost').searchParams;
      const [data,zoneVersions]=await Promise.all([library.read(),new CloudZones(api).versions()]);
      const full=Object.values(data.activities).sort((a,b)=>(b.date||'').localeCompare(a.date||'')||(b.time||'').localeCompare(a.time||'')||a.id.localeCompare(b.id));
      const defaultId=full[0]?.id||null,requested=params.get('activity');
      const id=(data.activityAliases&&Object.hasOwn(data.activityAliases,requested)?data.activityAliases[requested]:requested)||defaultId;
      const activity=params.has('activity')?(Object.hasOwn(data.activities,id)?data.activities[id]:null):undefined;
      if(requested&&!activity)throw new CloudError(404,'This activity isn’t in your record.');
      const activities=params.has('activity')?full.map(row=>{
        const {id,title,date,sport,source,distance,timer,moving,elapsed,running}=row;
        return {id,title,date,sport,source,kind:activityKind(row),distance,timer,moving,elapsed,running};
      }):full;
      const feedback=activity?{[id]:data.feedback[id]}:data.feedback;
      send(200,{mapTilerBrowserKey:env.MAPTILER_BROWSER_KEY?.trim()||null,zoneVersions,activities,activity,activityAliases:data.activityAliases,defaultId,feedback,viewer:api.user,mode:'private-training-record',localLibrary:true,cloudLibrary:true,importLimitMB:3.5,garmin:{...data.garminSync,configured:garminConfigured,running:false}});return;
    }
    if(route==='feedback'&&request.method==='POST'){const body=JSON.parse((await readBody(request)).toString()),data=await library.read();send(200,await library.save(body.id,body.draft,Object.keys(data.activities)));return;}
    if(route==='import'&&request.method==='POST'){send(200,await library.import(await readBody(request)));return;}
    if(route==='restore'&&request.method==='POST'){send(200,await library.restore(JSON.parse((await readBody(request)).toString())));return;}
    if(route==='sync'&&request.method==='POST'){
      const key=credentials?await credentials.read():null;
      if(!key)throw new CloudError(409,'Connect Garmin in Account before syncing your account.');
      const claim=await api.json('/rest/v1/rpc/claim_fitness_sync',{method:'POST',body:{}});if(!claim)throw new CloudError(409,'A Garmin sync is already running.');
      try{
        const profiles=await api.json(`/rest/v1/fitness_profiles?owner_id=eq.${api.config.owner}&select=timezone`);
        const result=await new GarminSync(library,{keyReader:async()=>key,cutoff:'2026-07-01',
          recoveryAnchor:localDay(profiles[0]?.timezone||'Australia/Sydney')}).run();
        send(result.complete?200:502,result.complete?result:{...result,error:result.errors[0]?.message||'Garmin sync was interrupted. Retry to continue.'});
      }
      finally{await api.json('/rest/v1/rpc/release_fitness_sync',{method:'POST',body:{claim_id:claim}}).catch(()=>{});}return;
    }
    if(route==='export'&&request.method==='GET'){
      const data=await library.exportBackup(),key=`${api.config.owner}/exports/${randomUUID()}.json`;
      const upload=await api.request('/storage/v1/object/fitness-private/'+key,{method:'POST',body:JSON.stringify(data),headers:{'Content-Type':'application/json','x-upsert':'false'}});if(!upload.ok)throw new CloudError(503,'The private backup could not be prepared.');
      const signed=await api.json('/storage/v1/object/sign/fitness-private/'+key,{method:'POST',body:{expiresIn:60}});if(!signed.signedURL?.startsWith('/object/sign/'))throw new CloudError(503,'The backup link could not be prepared.');
      const url=config.url+'/storage/v1'+signed.signedURL+'&download=fitness-library.json';
      if(new URL(request.url,'http://localhost').searchParams.get('prepare')==='1'){send(200,{url});return;}
      response.statusCode=302;response.setHeader('Location',url);response.end();return;
    }
    throw new CloudError(405,'This action is not available.');
  }catch(error){send(error instanceof CloudError?error.status:500,{error:error instanceof CloudError?error.message:'The private request could not complete. Your saved data is preserved.'});}
}
