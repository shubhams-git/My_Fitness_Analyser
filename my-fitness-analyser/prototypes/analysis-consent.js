export const OPENROUTER_DISCLOSURE = { training: 'openrouter-training-v2', weight: 'openrouter-weight-v1' };
export const ERGO_TRAINING_DISCLOSURE = 'training-vercel-openrouter-v1';

export async function requestAnalysisEnrichment(request, url, review, enabled) {
  const evidenceHash = review?.report?.evidenceHash;
  if (!enabled || !evidenceHash) return null;
  try {
    const result = await request(url + '&enrich=1', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ evidenceHash })
    });
    if (result?.evidenceHash === evidenceHash) return result;
  } catch {
    // The recorded report is already displayed.
  }
  return null;
}
