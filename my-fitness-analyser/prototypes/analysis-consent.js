export const AI_SHARING_DISCLOSURE = 'fitness-ai-sharing-v1';
export const AI_SHARING_CHANGED = 'mfa-ai-preference-changed';

export async function requestAnalysisEnrichment(request, url, review, enabled) {
  const evidenceHash = review?.report?.evidenceHash;
  if (!enabled || !evidenceHash) return null;
  const result = await request(url + '&enrich=1', {
    method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ evidenceHash })
  });
  return result?.evidenceHash === evidenceHash ? result : null;
}
