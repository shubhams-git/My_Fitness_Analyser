import { activityCoachingAnalytics } from '../prototypes/garmin-coaching.mjs';
import { distanceAxis } from '../prototypes/activity-analysis.js';
import { shiftDay } from '../prototypes/goal-model.js';

const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const distance = sessions => sessions.reduce((sum, session) => sum + (session.distanceM ?? 0), 0);

export function coachingKind(session, activity, override) {
  if (override === 'run' || override === 'walk-like') return override;
  if (Number.isFinite(session.distanceM) && session.distanceM < 500) return 'fragment';
  const best400 = session.bestEfforts?.find(effort => effort.distanceM === 400)?.elapsedS;
  if (!session.run || Number.isFinite(activity?.cadence) && activity.cadence < 135 ||
      Number.isFinite(best400) && best400 > 216) return 'walk-like';
  return 'run';
}

function halfMeasurements(activity) {
  const records = activity?.records ?? [];
  if (!distanceAxis(records)) return [];
  const rows = records.filter(row => Number.isFinite(row.distance) && Number.isFinite(row.t));
  if (rows.length < 2 || rows.at(-1).distance - rows[0].distance < 3000) return [];
  const start = rows[0].distance, end = rows.at(-1).distance, middle = (start + end) / 2;
  return [[start, middle], [middle, end]].map(([from, to]) => {
    let duration = 0, coverage = 0, heartSeconds = 0, weightedHeart = 0;
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1], b = rows[i];
      const metres = b.distance - a.distance;
      const seconds = b.t - a.t;
      const overlap = Math.min(to, b.distance) - Math.max(from, a.distance);
      const stopped = metres === 0 && a.distance >= from && a.distance < to;
      if (!stopped && overlap <= 0) continue;
      if (metres < 0 || seconds <= 0 || seconds > 15 || metres / seconds > 12) return {};
      const elapsed = stopped ? seconds : seconds * overlap / metres;
      duration += elapsed;
      if (!stopped) coverage += overlap;
      if (Number.isFinite(a.hr) && a.hr > 0) {
        heartSeconds += elapsed;
        weightedHeart += elapsed * a.hr;
      }
    }
    if (Math.abs(coverage - (to - from)) > .1) return {};
    return { pace: duration / coverage * 1000, heart: heartSeconds >= .8 * duration ? weightedHeart / heartSeconds : null };
  });
}

export function addCoachingDecisionEvidence(content, { library, data, anchor, selected, classifications, detailRuns, add }) {
  const candidates = data.sessions.filter(s => classifications.has(s.id) && s.date <= anchor);
  const runs = candidates.filter(s => classifications.get(s.id) === 'run');
  const refsById = new Map(selected.map((s, i) => [s.id, content.sessions[i].ref]));
  const facts = new Map(content.facts.map(fact => [fact.id, fact]));
  content.today = new Intl.DateTimeFormat('en-AU',{weekday:'short',timeZone:'UTC'}).format(new Date(anchor));
  const devices = new Set();
  for (const [index, session] of selected.entries()) {
    const row = content.sessions[index];
    row.kind = classifications.get(session.id);
    if (row.kind !== 'run') continue;
    const ref = row.ref, activity = library.activities[session.id], detail = activity?.provider?.detail;
    const answers = library.feedback[session.id]?.answers;
    const effort = Number(answers?.effort);
    if (Number.isInteger(effort) && effort >= 1 && effort <= 10) row.effort = effort;
    add(ref + '.daysAgo', 'Days since the run', row.daysAgo, 'days', [ref]);
    if (!detailRuns.has(session.id)) continue;
    if (['Forerunner 965','Forerunner 255 Music'].includes(activity?.device)) devices.add(activity.device);
    add(ref + '.maxHrBpm', 'Peak recorded heart rate', activity?.maxHr, 'bpm', [ref]);
    const analytics = { ...activityCoachingAnalytics(detail?.summaryDTO), ...detail?.coachingAnalytics };
    for (const [name, label, unit] of [
      ['aerobicTrainingEffect','Garmin aerobic training effect','/5'],
      ['anaerobicTrainingEffect','Garmin anaerobic training effect','/5'],
      ['activityTrainingLoad','Garmin activity training load','points']
    ]) add(ref + '.' + name, label, analytics[name], unit, [ref]);

    const reviewed = session.zones?.heart;
    const provider = analytics.hrZoneSeconds;
    const garminZones = Array.isArray(provider) && provider.length === 5 &&
      provider.every(n => Number.isFinite(n) && n >= 0) && provider.some(n => n > 0);
    const seconds = garminZones ? provider : reviewed?.bins?.map(bin => bin.seconds);
    const measuredSeconds = seconds?.reduce((sum, value) => sum + value, 0);
    if (measuredSeconds > 0 && seconds.length === 5) {
      row.hrZoneSource = garminZones ? 'Garmin activity zones' : 'app-configured zones';
      add(ref + '.hrZoneMeasuredSeconds', 'Heart-rate time classified into zones', measuredSeconds, 's', [ref]);
      for (const [name, values] of [['easy',seconds.slice(0,2)],['steady',seconds.slice(2,3)],['hard',seconds.slice(3)]])
        add(ref + '.' + name + 'ZonePct', 'Share of Garmin or app zoned time in ' + name + ' bucket',
          values.reduce((sum,value)=>sum+value,0) / measuredSeconds * 100, '%', [ref]);
    }
    if (!garminZones && reviewed?.boundaries) row.hrZoneBoundariesBpm = reviewed.boundaries;
    if (session.distanceM < 3000) continue;
    const [first, second] = halfMeasurements(activity);
    if (!first || !second) continue;
    for (const [name, measurements] of [['firstHalf', first], ['secondHalf', second]]) {
      add(row.ref + '.' + name + 'Pace', name === 'firstHalf' ? 'First-half pace' : 'Second-half pace', measurements.pace, 's/km', [row.ref]);
      add(row.ref + '.' + name + 'Hr', name === 'firstHalf' ? 'First-half heart rate' : 'Second-half heart rate', measurements.heart, 'bpm', [row.ref]);
    }
    add(row.ref + '.halfPaceChange', 'Second-half minus first-half pace', second.pace - first.pace, 's/km', [row.ref]);
    if (Number.isFinite(first.heart) && Number.isFinite(second.heart))
      add(row.ref + '.halfHrChange', 'Second-half minus first-half heart rate', second.heart - first.heart, 'bpm', [row.ref]);
  }

  const paces = runs.map(s => s.paceSPerKm).filter(Number.isFinite).sort((a, b) => a - b);
  if (paces.length) add('history.medianRunPace', 'Median recorded run pace', average(paces.slice(Math.floor((paces.length - 1) / 2), Math.floor(paces.length / 2) + 1)), 's/km');
  const measured = runs.map(s => s.distanceM).filter(Number.isFinite);
  if (measured.length) add('history.longestRun', 'Longest recorded run', Math.max(...measured), 'm');
  const detailRefs = new Set([...detailRuns].map(id => refsById.get(id)));
  const visibleRuns = content.sessions.filter(s => s.kind === 'run' && (s.daysAgo < 28 || detailRefs.has(s.ref)));
  const splitRuns = visibleRuns.filter(s => facts.has(s.ref + '.splitChange'));
  const finishes = splitRuns.filter(s => facts.get(s.ref + '.splitChange').value < 0);
  if (splitRuns.length) {
    add('pattern.splitRuns', 'Runs with measured opening and closing kilometres in this packet', splitRuns.length, 'count');
    add('pattern.fasterFinishes', 'Runs in this packet that closed faster than they opened', finishes.length, 'count', finishes.map(s => s.ref));
  }
  const athlete = devices.size === 1 ? { device:[...devices][0] } : {};
  const profile = library.garminHeartProfile;
  const profileAge = (Date.parse(anchor)-Date.parse(profile?.observedOn))/86400000;
  if (profileAge >= 0 && profileAge < 28) {
    athlete.hrProfileSource = 'Last synced Garmin ' + profile.zoneSport + ' settings; historical zones can differ';
    if (profile.hrZoneFloorsBpm) athlete.hrZoneFloorsBpm = profile.hrZoneFloorsBpm;
    add('athlete.maxHrBpm','Max heart rate used by Garmin settings',profile.maxHrBpm,'bpm');
    add('athlete.lactateThresholdHrBpm','Lactate threshold heart rate used by Garmin settings',profile.lactateThresholdHrBpm,'bpm');
  }
  const hrSource = library.coachingPreferences?.hrSource;
  if (['wrist','chest strap','mixed'].includes(hrSource)) athlete.hrSource = hrSource;
  if (Object.keys(athlete).length) content.athlete = athlete;
  for (const [domain, key, unit, threshold] of [
    ['sleep','sleepS','s',1800], ['hrv','overnightMs','ms',8], ['wellness','restingHrBpm','bpm',5]
  ]) {
    const values = (start,end) => Array.from({length:end-start},(_,i)=>
      library.garminRecovery?.[domain]?.days?.[shiftDay(anchor,-(i+start))]?.[key]).filter(Number.isFinite);
    const recent = values(1,8), baseline = values(8,29);
    if (recent.length < 4 || baseline.length < 10) continue;
    const current = average(recent), prior = average(baseline);
    if (Math.abs(current-prior) < Math.max(threshold, domain==='hrv'?prior*.15:0)) continue;
    add('recoveryShift.'+key+'.recent', 'Recent completed seven-day mean', current, unit);
    add('recoveryShift.'+key+'.baseline', 'Prior observed baseline mean', prior, unit);
    add('recoveryShift.'+key+'.observedChange', 'Recent mean minus baseline', current-prior, unit);
  }
  if (content.goalContext.weekly) {
    const goal = data.goals.weekly;
    const counted = candidates.filter(s => goal.sessionIds.includes(s.id));
    const runOnly = Math.min(goal.done, Math.round(distance(counted.filter(s => classifications.get(s.id) === 'run'))));
    const walkLike = counted.filter(s => classifications.get(s.id) === 'walk-like');
    const walkOnly = Math.min(goal.done-runOnly, Math.round(distance(walkLike)));
    add('goal.weekly.walkLikeCurrent', 'Weekly goal distance classified as walk-like', walkOnly, 'm',
      walkLike.map(s => refsById.get(s.id)).filter(Boolean));
    add('goal.weekly.runOnlyCurrent', 'Weekly goal distance classified as running', runOnly, 'm');
    add('goal.weekly.otherCurrent', 'Remaining portion of counted goal distance, including fragments',
      goal.done-runOnly-walkOnly, 'm');
    if (goal.done > 0) add('goal.weekly.runShare', 'Share of weekly goal progress classified as running', runOnly / goal.done * 100, '%');
    if (goal.daysLeft > 0) add('goal.weekly.neededPerDay', 'Remaining distance per day after today', goal.remaining / goal.daysLeft, 'm');
  }
  const event = library.coachingPreferences?.event;
  const daysAway = Math.round((Date.parse(event?.date) - Date.parse(anchor)) / 86400000);
  if (daysAway >= 0 && Number.isFinite(event?.distanceM)) {
    content.goalContext.event = { ...(event.name?{name:event.name}:{}), distanceM: event.distanceM, daysAway };
    add('goal.event.distance', 'Upcoming event distance', event.distanceM, 'm');
    add('goal.event.daysAway', 'Days until the event', daysAway, 'days');
  }
  const pain = content.sessions.slice(0, 3).filter(s => s.discomfort === 'mild' || s.discomfort === 'affected');
  if (pain.length) add('safety.recentDiscomfort', 'Recent sessions with reported discomfort', pain.length, 'count', pain.map(s => s.ref));
  content.coachingDecision = pain.length || facts.has('safety.affected') ? 'pain' :
    daysAway >= 0 && daysAway <= 14 && content.goalContext.event ? 'event' :
    content.goalContext.weekly?.status === 'active' ? 'weekly' : 'pattern';
}
