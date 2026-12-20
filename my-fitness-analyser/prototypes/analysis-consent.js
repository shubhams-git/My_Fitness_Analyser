export const AI_SHARING_DISCLOSURE = 'fitness-ai-sharing-v1';
export const AI_SHARING_CHANGED = 'mfa-ai-preference-changed';

export async function requestAnalysisEnrichment(request, url, review, enabled, ticket) {
  const evidenceHash = review?.report?.evidenceHash;
  if (!enabled || !evidenceHash) return null;
  const result = await request(url + '&enrich=1', {
    method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ evidenceHash, ticket })
  });
  return result?.evidenceHash === evidenceHash ? result : null;
}

export const analysisPending=job=>['queued','running'].includes(job?.state);
export function analysisStatusMessage(job,ready){
  if(job?.state==='queued')return 'AI update queued.';
  if(job?.state==='running')return 'AI is preparing your update.';
  if(job?.state==='ready')return ready;
  if(job?.state==='cancelled')return 'Your record or sharing choice changed. The current analysis is shown.';
  if(job?.state==='recorded')return 'AI couldn’t finish. Your analysis is still available.';
  return '';
}

export async function observeAnalysisRefresh({request,url,job,signal,onState}){
  const stop=Date.now()+95000;
  while(analysisPending(job)&&!signal?.aborted&&Date.now()<stop){
    const delay=Math.min(5000,Math.max(1000,job.pollAfterMs??2000));
    await new Promise(resolve=>setTimeout(resolve,delay));
    if(signal?.aborted)return;
    const timeout=AbortSignal.timeout(Math.max(1,Math.min(7000,stop-Date.now())));
    const pollSignal=signal?AbortSignal.any([signal,timeout]):timeout;
    const state=await request(url+'&view=job&id='+encodeURIComponent(job.jobId),{signal:pollSignal}).catch(()=>undefined);
    if(state===undefined)continue;
    job=state.job;
    if(!signal?.aborted)onState(job);
  }
  if(signal?.aborted)return;
  return analysisPending(job)?{...job,state:'recorded',reason:'deadline'}:job;
}
