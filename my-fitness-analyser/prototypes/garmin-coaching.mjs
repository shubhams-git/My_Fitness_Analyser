export function activityCoachingAnalytics(summary = {}, listed = {}) {
  const between = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
  const analytics = {};
  const benefit = {
    RECOVERY:'recovery', AEROBIC_BASE:'base', TEMPO:'tempo', LACTATE_THRESHOLD:'threshold',
    VO2MAX:'vo2max', ANAEROBIC_CAPACITY:'anaerobic', SPRINT:'sprint'
  }[summary.trainingEffectLabel ?? listed.trainingEffectLabel];
  if (benefit) analytics.primaryBenefit = benefit;
  const speed = summary.avgGradeAdjustedSpeed ?? listed.avgGradeAdjustedSpeed;
  if (between(speed, .5, 12)) analytics.gapSPerKm = 1000 / speed;
  for (const [name,value,min,max] of [
    ['groundContactMs',summary.groundContactTime ?? listed.avgGroundContactTime,80,600],
    ['verticalRatioPct',summary.verticalRatio ?? listed.avgVerticalRatio,1,30],
    ['runningPowerW',summary.averagePower ?? listed.avgPower,0,2000],
    ['cadenceSpm',listed.averageRunningCadenceInStepsPerMinute,40,260]
  ]) if (between(value,min,max)) analytics[name] = value;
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
  const zoneBasis = {
    PERCENT_MAX_HR:'%MaxHR', PERCENT_HRR:'%HRR', PERCENT_LTHR:'%LTHR',
    MAX_HR:'%MaxHR', HR_MAX:'%MaxHR', HRR:'%HRR', HR_RESERVE:'%HRR', LTHR:'%LTHR', LACTATE_THRESHOLD:'%LTHR'
  }[zoneSet.trainingMethod];
  const profile = { ...(zoneBasis?{zoneBasis}:{}), zoneSport:zoneSet.sport === 'RUNNING' ? 'running' : 'default' };
  if (floors.every((value,i) => Number.isFinite(value) && value >= (i === 0 ? 0 : 40) && value <= 250 &&
      (i === 0 || value > floors[i-1]))) profile.hrZoneFloorsBpm = floors;
  if (validHeartRate(zoneSet.maxHeartRateUsed)) profile.maxHrBpm = zoneSet.maxHeartRateUsed;
  if (validHeartRate(zoneSet.lactateThresholdHeartRateUsed))
    profile.lactateThresholdHrBpm = zoneSet.lactateThresholdHeartRateUsed;
  return Object.keys(profile).length > 1 ? profile : null;
}

export async function fetchGarminHeartProfile(client,{onError}={}) {
  try {
    const rows = await client.json('/biometric-service/heartRateZones/v2', {signal:AbortSignal.timeout(8000)});
    return garminHeartProfile(rows);
  } catch(error) {
    onError?.(error);
    return null;
  }
}

export function fitCoachingAnalytics(session) {
  const analytics = activityCoachingAnalytics({
    avgGradeAdjustedSpeed:session.avgGradeAdjustedSpeed, groundContactTime:session.avgStanceTime,
    verticalRatio:session.avgVerticalRatio, averagePower:session.avgPower,
    trainingEffect:session.totalTrainingEffect, anaerobicTrainingEffect:session.totalAnaerobicTrainingEffect
  });
  if (Number.isFinite(session.workoutRpe) && session.workoutRpe >= 0 && session.workoutRpe <= 100)
    analytics.garminRpe = session.workoutRpe / 10;
  if (Number.isFinite(session.workoutFeel) && session.workoutFeel >= 0 && session.workoutFeel <= 100)
    analytics.garminFeel = session.workoutFeel;
  return analytics;
}
