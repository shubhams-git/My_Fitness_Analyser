export function activityCoachingAnalytics(summary = {}, listed = {}) {
  const between = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
  const analytics = {};
  for (const [name, value, max] of [
    ['aerobicTrainingEffect', summary.trainingEffect ?? listed.aerobicTrainingEffect, 5],
    ['anaerobicTrainingEffect', summary.anaerobicTrainingEffect ?? listed.anaerobicTrainingEffect, 5],
    ['activityTrainingLoad', summary.activityTrainingLoad ?? listed.activityTrainingLoad, 100000]
  ]) {
    if (between(value, 0, max)) analytics[name] = value;
  }
  const zones = Array.from({length: 5}, (_, index) => listed['hrTimeInZone_' + (index + 1)]);
  if (zones.every(value => between(value, 0, 86400)) && zones.some(value => value > 0)) analytics.hrZoneSeconds = zones;
  return analytics;
}

export function garminHeartProfile(rows) {
  if (!Array.isArray(rows)) return null;
  const zoneSet = ['RUNNING', 'DEFAULT'].map(sport => rows.filter(row => row?.sport === sport))
    .find(matches => matches.length === 1)?.[0];
  if (!zoneSet) return null;
  const floors = Array.from({length:5}, (_, i) => zoneSet['zone' + (i + 1) + 'Floor']);
  const validHeartRate = value => Number.isFinite(value) && value >= 40 && value <= 250;
  const profile = { zoneSport:zoneSet.sport === 'RUNNING' ? 'running' : 'default' };
  if (floors.every((value,i) => Number.isFinite(value) && value >= (i === 0 ? 0 : 40) && value <= 250 &&
      (i === 0 || value > floors[i-1]))) profile.hrZoneFloorsBpm = floors;
  if (validHeartRate(zoneSet.maxHeartRateUsed)) profile.maxHrBpm = zoneSet.maxHeartRateUsed;
  if (validHeartRate(zoneSet.lactateThresholdHeartRateUsed))
    profile.lactateThresholdHrBpm = zoneSet.lactateThresholdHeartRateUsed;
  return Object.keys(profile).length > 1 ? profile : null;
}

export async function fetchGarminHeartProfile(client) {
  try {
    const rows = await client.json('/biometric-service/heartRateZones/v2', {signal:AbortSignal.timeout(8000)});
    return garminHeartProfile(rows);
  } catch {
    return null;
  }
}
