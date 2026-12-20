import {mountGoals} from './goals-view.js';
import {mountZoneSettings} from './zone-settings.js';
import { observeGarmin,privateJson,refreshView,startGarminCheck } from './session.js';
import { AI_SHARING_CHANGED, AI_SHARING_DISCLOSURE } from './analysis-consent.js';
import { heartRateSources } from './coaching-content.js';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const chevron = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
const disclosure = (title, body) => `<details class="ac-disclosure"><summary><h3>${title}</h3>${chevron}</summary><div class="ac-task-body">${body}</div></details>`;
const groupLink = (id, label) => `<a href="#${id}">${label}${chevron}</a>`;
const accountMarkup = `
<main id="account-main" class="ac-main">
  <header class="ac-intro">
    <h1>Account</h1>
    <div class="ac-identity">
      <span id="avatar" class="ac-avatar" aria-hidden="true"></span>
      <div><p id="member-name"></p><p id="member-email"></p></div>
    </div>
  </header>
  <nav class="ac-index" aria-label="Account settings">
    ${groupLink('connections','Garmin & imports')}
    ${groupLink('training-settings','Goals & zones')}
    ${groupLink('privacy','Privacy & display')}
    ${groupLink('account-security','Backup & security')}
  </nav>
  <section class="ac-group" id="connections" tabindex="-1">
    <h2>Garmin & imports</h2>
    <div class="ac-group-body">
      <section class="ac-garmin" id="garmin-connection" tabindex="-1">
        <div class="ac-card-heading"><h3>Garmin Connect</h3><span class="ac-badge" id="garmin-status"></span></div>
        <p id="garmin-description"></p>
        <div id="garmin-sync-state" class="ac-sync-state" hidden>
          <p id="garmin-sync-message" role="status"></p>
          <p id="garmin-last-check" hidden>Last successful check <time></time></p>
          <a id="garmin-latest" hidden>Open synced session</a>
        </div>
        <div class="ac-actions">
          <button id="sync-garmin" class="secondary-button" type="button" hidden>Check now</button>
          <button id="replace-garmin-key" class="text-button" type="button" aria-expanded="false" aria-controls="garmin-key-form" hidden>Replace API key</button>
        </div>
        <form id="garmin-key-form" method="post" hidden>
          <label for="garmin-key">Garmin Personal API key</label>
          <input id="garmin-key" name="garmin-key" type="password" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="garmin-description" maxlength="1800" required>
          <button type="submit" class="secondary-button">Connect Garmin</button>
        </form>
        <p id="garmin-key-status" role="status"></p>
      </section>
      ${disclosure('Import a FIT file', `
        <p>Choose an original running or walking recording from your device or Garmin Connect.</p>
        <label class="ac-file-label" for="fit-file">Choose a FIT file ${chevron}</label>
        <input id="fit-file" name="fit-file" class="ac-file-input" type="file" accept=".fit,.FIT" aria-describedby="fit-status">
        <p id="fit-status" role="status"></p>`)}
      ${disclosure('Import screenshots', `
        <p>Upload Nike Run Club or Strava screenshots showing the date, summary and splits. Your images stay private while they’re reviewed.</p>
        <form id="screenshot-form">
          <label for="provider">Source</label>
          <select id="provider" name="provider"><option value="nike-run-club">Nike Run Club</option><option value="strava">Strava</option></select>
          <label class="ac-file-label" for="screenshots">Choose screenshots ${chevron}</label>
          <input id="screenshots" name="screenshots" class="ac-file-input" type="file" accept="image/jpeg,image/png" aria-describedby="file-selection screenshot-status" multiple required>
          <p id="file-selection">JPG or PNG · up to 20 images · 3.5 MB each</p>
          <button type="submit" class="primary-button">Upload for review</button>
          <p id="screenshot-status" role="status"></p>
        </form>`)}
      ${disclosure('Screenshot review queue', '<div id="submissions"></div>')}
    </div>
  </section>
  <section class="ac-group" id="training-settings" tabindex="-1">
    <h2>Goals & running zones</h2>
    <div class="ac-group-body">
      <section id="goals" class="zn-settings" aria-label="Your goals"></section>
      <section id="upcoming-event" class="zn-settings ac-coaching-setting" tabindex="-1"><h2>Upcoming event</h2><p role="status">Loading settings...</p></section>
      <section id="running-zones" class="zn-settings" aria-label="Your running zones"></section>
      <section id="heart-rate-source" class="zn-settings ac-coaching-setting" tabindex="-1"><h2>Heart-rate source</h2><p role="status">Loading settings...</p></section>
    </div>
  </section>
  <section class="ac-group" id="privacy" tabindex="-1">
    <h2>Privacy & display</h2>
    <div class="ac-group-body">
      <section id="ai-settings" class="ac-setting" tabindex="-1" aria-labelledby="ai-sharing-title">
        <div class="ac-card-heading">
          <h3 id="ai-sharing-title">AI data sharing</h3>
          <button id="ai-sharing-switch" class="secondary-button ac-ai-switch" type="button" role="switch"
            aria-checked="false" aria-labelledby="ai-sharing-title" aria-describedby="ai-sharing-description" disabled>Loading…</button>
        </div>
        <p id="ai-sharing-description">Allow AI analysis in Journal, Training and Workouts through OpenRouter, Vercel AI Gateway and their model providers, including Amazon Bedrock.</p>
        <details class="ac-ai-details"><summary>What is shared</summary>
          <p>When you update an insight or brief, we share weight measurements and trends, or your weekly plan, recent workouts and splits, structured check-ins, goals, event name, heart-rate zones and recovery measurements.</p>
          <p>Opening the app or saving workouts can also trigger set review using coded loads, reps and equipment types. Account identifiers, GPS routes and private notes stay private.</p>
        </details>
        <p id="ai-sharing-status" role="status"></p>
        <button id="ai-sharing-retry" class="text-button" type="button" hidden>Try again</button>
      </section>
      <section class="ac-setting">
        <h3>Visual motion</h3><p>Reduce animations and use manual route replay.</p><div class="ac-controls"></div>
      </section>
    </div>
  </section>
  <section class="ac-group" id="account-security" tabindex="-1">
    <h2>Backup & security</h2>
    <div class="ac-group-body">
      ${disclosure('Export your record', `
        <p>Download your saved measurements, check-ins and original files. Restoring this backup requires a reviewed database import. Your <a href="/training?view=workouts">workout plan and set logs</a> have a separate backup under Plan.</p>
        <a class="secondary-button" id="export-record" href="/api/export">Download private backup ${chevron}</a>
        <p id="export-status" role="status"></p>`)}
      ${disclosure('Change password', `
        <form id="password-form">
          <label for="new-password">New password</label>
          <input id="new-password" name="new-password" type="password" autocomplete="new-password" minlength="12" maxlength="1024" aria-describedby="password-requirement" required>
          <p id="password-requirement">Use at least 12 characters.</p>
          <label for="confirm-password">Confirm new password</label>
          <input id="confirm-password" name="confirm-password" type="password" autocomplete="new-password" minlength="12" maxlength="1024" aria-describedby="password-status" required>
          <button class="secondary-button" type="submit">Update password</button>
          <p id="password-status" role="status"></p>
        </form>`)}
      <section class="ac-setting ac-session">
        <div><h3>Browser session</h3><p>Sign out when you’re done on a shared device.</p></div>
        <button class="session-exit" type="button" data-session-exit aria-haspopup="dialog">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 4H5v16h8M10 12h10m-4-4 4 4-4 4"/></svg>Sign out
        </button>
      </section>
    </div>
  </section>
</main>`;

const coachingSettingsUrl='/api/private?route=coaching-input';
async function mountTrainingInputs(eventSection,sourceSection,signal){
 const fields = [
  {root:eventSection,heading:'Upcoming event',action:'event',fields:settings=>`
   <div class="ac-coaching-fields">
    <label class="ac-event-name">Event name <input type="text" name="name" maxlength="80" value="${esc(settings.event?.name)}"></label>
    <label>Date <input type="date" name="date" required value="${esc(settings.event?.date)}"></label>
    <label>Distance (km) <input type="number" name="distance" min="0.1" max="500" step="0.001" required value="${settings.event?settings.event.distanceM/1000:''}"></label>
   </div>`,
   value:fields=>({event:{name:fields.name.trim(),date:fields.date,distanceM:Math.round(Number(fields.distance)*1000)}}),
   clear:settings=>Boolean(settings.event),success:'Event saved.'},
  {root:sourceSection,heading:'Heart-rate source',action:'hr-source',fields:settings=>`
   <label>Usual sensor for your runs <select name="source"><option value="">Unknown</option>
    ${Object.entries(heartRateSources).map(([value,label])=>`<option value="${value}"${settings.hrSource===value?' selected':''}>${label}</option>`).join('')}
   </select></label>`,
   value:fields=>({source:fields.source||null}),success:'Heart-rate source saved.'}
 ];
 let settings;
 try{settings=await privateJson(coachingSettingsUrl,{signal});}
 catch(error){
  if(signal.aborted)return;
  for(const {root} of fields){
   const status=root.querySelector('[role=status]');
   if(!status)continue;
   status.textContent=error.message+' ';
   const retry=document.createElement('button');
   retry.type='button';retry.className='text-button';retry.textContent='Try again';
   retry.onclick=()=>{
    for(const entry of fields)entry.root.querySelector('[role=status]').textContent='Loading settings...';
    void mountTrainingInputs(eventSection,sourceSection,signal);
   };
   status.append(retry);
  }
  return;
 }
 if(signal.aborted)return;
 function render(config,message=''){
  const {root,heading,action}=config;
  root.innerHTML=`<h2>${heading}</h2><form class="zn-form">
    <fieldset>${config.fields(settings)}<div class="zn-actions">
     <button class="secondary-button" type="submit">${action==='event'?'Save event':'Save heart-rate source'}</button>
     ${config.clear?.(settings)?'<button type="button" class="text-button" data-remove-event>Remove event</button>':''}
    </div></fieldset><p class="zn-status" role="status">${message}</p></form>`;
  const form=root.querySelector('form'),status=form.querySelector('[role=status]');
  async function save(data,success){
   const fieldset=form.querySelector('fieldset');
   fieldset.disabled=true;
   status.setAttribute('role','status');
   status.textContent='Saving...';
   try{
    await privateJson(coachingSettingsUrl,{method:'POST',signal,headers:{'Content-Type':'application/json'},
     body:JSON.stringify({action,...data})});
    if(signal.aborted)return;
    if(action==='event'){
     settings.event=data.event;
     const removeButton=form.querySelector('[data-remove-event]');
     if(Boolean(removeButton)!==Boolean(data.event)){
      render(config,success);
      root.querySelector(data.event?'[type=submit]':'[name=name]').focus({preventScroll:true});
      return;
     }
    }else settings.hrSource=data.source;
    status.textContent=success;
   }catch(error){
    if(!signal.aborted){status.setAttribute('role','alert');status.textContent=error.message;}
   }finally{fieldset.disabled=false;}
  }
  form.onsubmit=event=>{
   event.preventDefault();
   void save(config.value(Object.fromEntries(new FormData(form))),config.success);
  };
  const remove=form.querySelector('[data-remove-event]');
  if(remove)remove.onclick=()=>void save({event:null},'Event removed.');
 }
 fields.forEach(config=>render(config));
}

export function mountAccount({root,data,signal}){
root.innerHTML=accountMarkup;
const $=selector=>root.querySelector(selector);
const aiSwitch=$('#ai-sharing-switch'),aiStatus=$('#ai-sharing-status'),aiRetry=$('#ai-sharing-retry');
const aiUrl='/api/private?route=ai-consent';
let sharing,savingSharing=false;
function showSharing(value){
 sharing=value;
 aiSwitch.setAttribute('aria-checked',String(value.enabled));
 aiSwitch.textContent=value.enabled?'On':'Off';
 aiRetry.hidden=true;
}
async function loadSharing(){
 aiSwitch.disabled=true;
 try{
  const value=await privateJson(aiUrl,{signal});
  if(signal.aborted)return;
  showSharing(value);
  aiStatus.textContent=value.needsReview?'Review the sharing details and turn on AI for all three features.':'';
  aiSwitch.disabled=false;
 }catch(error){
  if(signal.aborted)return;
  aiStatus.textContent=error.message;
  aiRetry.hidden=false;
 }
}
aiRetry.addEventListener('click',loadSharing);
aiSwitch.addEventListener('click',async()=>{
 if(!sharing||savingSharing)return;
 savingSharing=true;
 aiSwitch.disabled=true;
 aiStatus.textContent='Saving your choice…';
 try{
  const value=await privateJson(aiUrl,{method:'POST',keepalive:true,headers:{'Content-Type':'application/json'},
   body:JSON.stringify({enabled:!sharing.enabled,disclosureVersion:AI_SHARING_DISCLOSURE})});
  try{localStorage.setItem(AI_SHARING_CHANGED,String(Date.now()));}catch{}
  if(!signal.aborted){
   showSharing(value);
   aiStatus.textContent=value.enabled?'AI data sharing is on.':'AI data sharing is off.';
  }
 }catch(error){if(!signal.aborted)aiStatus.textContent=error.message;}
 finally{savingSharing=false;aiSwitch.disabled=false;}
});
addEventListener('storage',event=>{if(event.key===AI_SHARING_CHANGED&&!savingSharing)void loadSharing();},{signal});
const exportLink=$('#export-record');
const exportStatus=$('#export-status');
exportLink.addEventListener('click',async event=>{
 if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
 event.preventDefault();if(exportLink.hasAttribute('aria-disabled'))return;
 exportLink.setAttribute('aria-disabled','true');exportStatus.textContent='Preparing your private backup…';
 try{const result=await privateJson('/api/export?prepare=1');if(!signal.aborted){exportStatus.textContent='Backup ready. Your browser will download it.';location.assign(result.url);}}
 catch(error){if(!signal.aborted)exportStatus.textContent=error.message||'Couldn’t prepare the backup. Try again.';}
 finally{exportLink.removeAttribute('aria-disabled');}
});
const garminForm=$('#garmin-key-form'),garminKey=$('#garmin-key'),replaceKey=$('#replace-garmin-key');
const checkGarmin=$('#sync-garmin'),garminBadge=$('#garmin-status');
let garminConnected=false,garminState;
const syncCopy={
 idle:['Automatic','The app checks Garmin in the background, even when this page is closed.'],
 checking:['Checking','Requesting a Garmin check…'],
 queued:['Queued','The check is queued. You can leave this page.'],
 activities:['Syncing','Checking recent activities in the background. You can leave this page.'],
 history:['Syncing','Checking older recordings. New activities appear in Training as they are saved.'],
 wellness:['Recovery data','Activity check complete. Updating sleep, HRV and steps in the background.'],
 current:['Checked','The latest Garmin activity check is complete.'],
 importing:['Activity found','Garmin listed a new activity. The full recording is importing in the background.'],
 reconnect:['Reconnect','Replace your Personal API key to resume automatic checks.'],
 'original-pending':['Waiting for Garmin','Garmin listed a session and is still preparing the original recording.'],
 'rate-limited':['Waiting for Garmin','Garmin asked us to wait. This check will retry automatically.'],
 recovery:['Recovery delayed','Activities are up to date. Garmin recovery data will be checked again.'],
 'history-limit':['History limit','Garmin returned more than 1,000 activities. Your saved sessions are available.'],
 incomplete:['Sync incomplete','Some Garmin activities could not be imported. You can try again.'],
 provider:['Garmin unavailable','Garmin didn’t respond. Your saved activities are available.'],
 storage:['Sync delayed','The app couldn’t confirm the save. It will retry automatically.'],
 unavailable:['Sync delayed','The check couldn’t finish. You can try again.'],
 offline:['Offline','Garmin will be checked when you’re back online.'],
 disconnected:['Reconnect','Save your Personal API key to resume automatic checks.']
};
function showGarminStatus(){
 const {status='idle',lastSuccessAt,imported=0,updated=0,activityId}=garminState??{};
 const phase=garminState?.phase;
 const pendingActivity=garminState?.pendingActivities?.[0];
 const key=status==='checking'&&phase!=='starting'&&phase?(phase==='recovery'?'wellness':phase):
  status==='current'&&pendingActivity?(syncCopy[pendingActivity.status]?pendingActivity.status:'importing'):status;
 const [label,message]=syncCopy[key]??syncCopy.unavailable;
 const attention=!['idle','checking','current'].includes(status);
 garminBadge.textContent=garminConnected?label:'Not connected';
 garminBadge.toggleAttribute('data-connected',garminConnected&&!attention);
 garminBadge.toggleAttribute('data-attention',garminConnected&&attention);
 $('#garmin-sync-state').hidden=!garminConnected;
 const saved=[imported?`${imported} ${imported===1?'activity':'activities'} added`:'',
  updated?`${updated} ${updated===1?'activity':'activities'} updated`:''].filter(Boolean).join(' · ');
 const retry=garminState?.pending&&attention&&garminState.retryIn>0
  ?' Next attempt in about '+Math.ceil(garminState.retryIn/60)+' min.':'';
 const copy=(pendingActivity?.title?`${pendingActivity.title}. ${message}`:
  saved?`${saved}. ${status==='current'?'':message}`.trim():message)+retry;
 const messageNode=$('#garmin-sync-message');
 if(messageNode.textContent!==copy)messageNode.textContent=copy;
 const timestamp=$('#garmin-last-check'),time=timestamp.querySelector('time');
 timestamp.hidden=!lastSuccessAt;
 if(lastSuccessAt){
  time.dateTime=lastSuccessAt;
  time.textContent=new Intl.DateTimeFormat('en-AU',{dateStyle:'medium',timeStyle:'short'}).format(new Date(lastSuccessAt));
 }
 const link=$('#garmin-latest');
 link.hidden=!activityId;
 if(activityId)link.href='/app.html?activity='+encodeURIComponent(activityId);
 checkGarmin.hidden=!garminConnected||status==='reconnect'||status==='disconnected';
 checkGarmin.disabled=['checking','rate-limited','offline'].includes(status);
 checkGarmin.textContent=attention?'Retry sync':'Check now';
}
function showGarmin({configured,connectable}){
 garminConnected=configured;
 $('#garmin-description').hidden=configured;
 $('#garmin-description').textContent=connectable?'Enter your Garmin Personal API key to import activities and available recovery data.':'You can import original FIT recordings below.';
 garminForm.hidden=!connectable||configured;
 replaceKey.hidden=!connectable||!configured;
 replaceKey.setAttribute('aria-expanded','false');
 replaceKey.textContent='Replace API key';
 garminForm.querySelector('button').textContent=configured?'Save replacement key':'Connect Garmin';
 showGarminStatus();
}
function showProfile(p){
 $('#member-name').textContent=p.user.displayName;
 $('#member-email').textContent=p.user.email;
 $('#avatar').textContent=Array.from(p.user.displayName)[0]?.toUpperCase()||'–';
 showGarmin(p.garmin);
 $('#submissions').innerHTML=p.submissions.length?p.submissions.map(s=>`<div class="ac-submission"><div><strong>${esc(s.original_name)}</strong><span>${s.provider==='strava'?'Strava':'Nike Run Club'} · ${new Date(s.created_at).toLocaleDateString('en-AU')}</span></div><span class="ac-badge">${esc(s.status.replaceAll('_',' '))}</span></div>`).join(''):'<p>No screenshots waiting for review.</p>';
}
replaceKey.addEventListener('click',()=>{
 garminForm.hidden=!garminForm.hidden;
 replaceKey.setAttribute('aria-expanded',String(!garminForm.hidden));
 replaceKey.textContent=garminForm.hidden?'Replace API key':'Cancel replacement';
 if(garminForm.hidden)garminForm.reset();
 else garminKey.focus();
});
garminForm.addEventListener('submit',async event=>{
 event.preventDefault();
 const button=garminForm.querySelector('button'),status=$('#garmin-key-status');
 button.disabled=replaceKey.disabled=true;
 status.textContent='Verifying your Garmin key…';
 try{
  await privateJson('/api/private?route=garmin-connection',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key:garminKey.value})});
  garminForm.reset();
  showGarmin({configured:true,connectable:true});
  status.textContent='Garmin key saved.';
  $('#garmin-connection').focus({preventScroll:true});
  startGarminCheck({force:true});
 }catch(error){if(!signal.aborted)status.textContent=error.message;}
 finally{button.disabled=replaceKey.disabled=false;}
});
checkGarmin.addEventListener('click',()=>startGarminCheck({force:true}));
observeGarmin(state=>{
 garminState=state;
 showGarminStatus();
},signal);
$('#fit-file').addEventListener('change',async event=>{const file=event.target.files[0];if(!file)return;const out=$('#fit-status');event.target.value='';if(file.size>3.5*1024*1024){out.textContent='Choose a FIT file no larger than 3.5 MB.';return;}event.target.disabled=true;out.textContent='Saving your recording…';try{const r=await privateJson('/api/import',{method:'POST',body:file});out.innerHTML=`${r.duplicate?'Already in your record.':'Recording saved.'} <a href="/app.html?activity=${encodeURIComponent(r.activity.id)}">Open session ↗</a>`;}catch(e){out.textContent=e.message;}finally{event.target.disabled=false;}});
$('#screenshots').addEventListener('change',event=>{$('#file-selection').textContent=event.target.files.length+' screenshots selected';});
$('#screenshot-form').addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget,files=[...$('#screenshots').files],button=form.querySelector('button'),out=$('#screenshot-status'),provider=$('#provider').value,fileSelection=$('#file-selection');if(!files.length||files.length>20||files.some(f=>f.size>3.5*1024*1024)){out.textContent='Choose up to 20 JPG or PNG files, each smaller than 3.5 MB.';return;}button.disabled=true;const batch=crypto.randomUUID();let done=0;try{for(const file of files){out.textContent=`Saving screenshot ${done+1} of ${files.length}…`;await privateJson('/api/private?route=screenshots',{method:'POST',headers:{'x-source-provider':provider,'x-import-batch':batch,'x-original-name':encodeURIComponent(file.name)},body:file});done++;}out.textContent=`${done} screenshots saved privately for review. They will appear as runs after their dates and figures are checked.`;form.reset();fileSelection.textContent='JPG or PNG · up to 20 images · 3.5 MB each';const profile=await refreshView('/api/private?route=profile','account',{force:true});if(!signal.aborted)showProfile(profile);}catch(e){out.textContent=`${done} saved. ${e.message} You can retry; identical images will not duplicate.`;}finally{button.disabled=false;}});
$('#password-form').addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget,out=$('#password-status'),button=form.querySelector('button');if($('#new-password').value!==$('#confirm-password').value){out.textContent='The passwords do not match.';$('#confirm-password').focus();return;}button.disabled=true;out.textContent='Updating your password…';try{await privateJson('/api/private?route=password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:$('#new-password').value})});form.reset();out.textContent='Password updated.';}catch(e){out.textContent=e.message;}finally{button.disabled=false;}});
showProfile(data);
void mountZoneSettings($('#running-zones'));
void mountGoals($('#goals'));
void mountTrainingInputs($('#upcoming-event'),$('#heart-rate-source'),signal);
void loadSharing();
}
