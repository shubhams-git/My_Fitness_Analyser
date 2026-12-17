export const OPENROUTER_DISCLOSURE = { training: 'openrouter-training-v3', weight: 'openrouter-weight-v1' };
export const ERGO_TRAINING_DISCLOSURE = 'training-vercel-openrouter-v2';

export async function requestAnalysisEnrichment(request, url, review, enabled) {
  const evidenceHash = review?.report?.evidenceHash;
  if (!enabled || !evidenceHash) return null;
  const result = await request(url + '&enrich=1', {
    method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ evidenceHash })
  });
  return result?.evidenceHash === evidenceHash ? result : null;
}
