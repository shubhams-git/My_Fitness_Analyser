import { recoveryMetrics } from '../prototypes/garmin-recovery.mjs';
import { RUN_INTENTS } from '../prototypes/activity-kind.js';
import { activityCoachingAnalytics } from '../prototypes/garmin-coaching.mjs';
import { distanceAxis } from '../prototypes/activity-analysis.js';
import { shiftDay } from '../prototypes/goal-model.js';

const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const analyticsFor = activity => ({
  ...activity?.fitCoaching,...activityCoachingAnalytics(activity?.provider?.detail?.summaryDTO),
  ...activity?.provider?.detail?.coachingAnalytics
});
function intensityBucket(session, activity, intent) {
  if (['easy_z2','run_walk_z2'].includes(intent)) return 'zoneTwo';
  if (['tempo','threshold','interval','race'].includes(intent)) return 'quality';
  if (intent) return null;
  const measured = analyticsFor(activity).hrZoneSeconds ?? session.zones?.heart?.bins?.map(bin=>bin.seconds);
  if (measured?.length!==5 || !measured.every(time=>Number.isFinite(time)&&time>=0)) return null;
  const total = measured.reduce((sum,time)=>sum+time,0);
  if (!(total>0 && session.durationS>0 && total>=.7*session.durationS)) return null;
  if (measured[1]/total>=.5) return 'zoneTwo';
  if ((measured[2]+measured[3]+measured[4])/total>.5) return 'quality';
  return null;
}

const distance = sessions => sessions.reduce((sum, session) => sum + (session.distanceM ?? 0), 0);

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

export function addCoachingDecisionEvidence(content, { library, data, anchor, selected, classifications, detailRuns, strengthEntries, add }) {
  const age = date => (Date.parse(anchor)-Date.parse(date))/86400000;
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
    const ref = row.ref, activity = library.activities[session.id];
    const intent = library.coachingPreferences?.intents?.[session.id];
    if (Object.hasOwn(RUN_INTENTS,intent)) row.intent = intent;
    if (['easy_z2','run_walk_z2'].includes(intent)) add(ref+'.intentZone','Intended heart-rate zone',2,'zone',[ref]);
    const answers = library.feedback[session.id]?.answers;
    const effort = Number(answers?.effort);
    if (Number.isInteger(effort) && effort >= 1 && effort <= 10) row.effort = effort;
    add(ref + '.daysAgo', 'Days since the run', row.daysAgo, 'days', [ref]);
    const analytics = analyticsFor(activity);
    if (analytics.primaryBenefit) row.garminBenefit = analytics.primaryBenefit;
    add(ref+'.garminRpe','Post-run effort reported in Garmin',analytics.garminRpe,'/10',[ref]);
    add(ref+'.garminFeel','Post-run feel reported in Garmin',analytics.garminFeel,'/100',[ref]);
    if (!detailRuns.has(session.id)) continue;
    if (['Forerunner 965','Forerunner 255 Music'].includes(activity?.device)) devices.add(activity.device);
    add(ref + '.maxHrBpm', 'Peak recorded heart rate', activity?.maxHr, 'bpm', [ref]);
    for (const [name, label, unit] of [
      ['aerobicTrainingEffect','Garmin aerobic training effect','/5'],
      ['anaerobicTrainingEffect','Garmin anaerobic training effect','/5'],
      ['activityTrainingLoad','Garmin activity training load','points'],
      ['gapSPerKm','Garmin grade-adjusted pace','s/km'],
      ['groundContactMs','Average ground contact time','ms'],
      ['verticalRatioPct','Average vertical ratio','%'],
      ['runningPowerW','Average recorded running power','W'],
      ['cadenceSpm','Average running cadence','spm']
    ]) add(ref + '.' + name, label, analytics[name] ?? (name==='cadenceSpm'?activity?.cadence:null), unit, [ref]);

    const reviewed = session.zones?.heart;
    const provider = analytics.hrZoneSeconds;
    const garminZones = Array.isArray(provider) && provider.length === 5 &&
      provider.every(n => Number.isFinite(n) && n >= 0) && provider.some(n => n > 0);
    const seconds = garminZones ? provider : reviewed?.bins?.map(bin => bin.seconds);
    const measuredSeconds = seconds?.reduce((sum, value) => sum + value, 0);
    if (measuredSeconds > 0 && seconds.length === 5) {
      seconds.forEach((value,index)=>add(ref+'.z'+(index+1)+'Pct','Share of classified time in Zone '+(index+1),100*value/measuredSeconds,'%',[ref]));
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

  const easyPaces = runs.filter(s=>age(s.date)<28 && intensityBucket(s,library.activities[s.id],library.coachingPreferences?.intents?.[s.id])==='zoneTwo')
    .map(s=>s.paceSPerKm).filter(Number.isFinite).sort((a,b)=>a-b);
  if(easyPaces.length) add('volume.28d.recent.medianZoneTwoPace','Median pace of recent Zone Two runs',average(easyPaces.slice(Math.floor((easyPaces.length-1)/2),Math.floor(easyPaces.length/2)+1)),'s/km');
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
    if (profile.zoneBasis) athlete.hrZoneBasis = profile.zoneBasis;
    if (profile.hrZoneFloorsBpm) athlete.hrZoneFloorsBpm = profile.hrZoneFloorsBpm;
    add('athlete.maxHrBpm','Max heart rate used by Garmin settings',profile.maxHrBpm,'bpm');
    add('athlete.lactateThresholdHrBpm','Lactate threshold heart rate used by Garmin settings',profile.lactateThresholdHrBpm,'bpm');
  }
  const hrSource = library.coachingPreferences?.hrSource;
  if (['wrist','chest strap','mixed'].includes(hrSource)) athlete.hrSource = hrSource;
  if (Object.keys(athlete).length) content.athlete = athlete;
  for (const [domain, key, unit, threshold] of [
    ['sleep','sleepS','s',1800], ['sleep','score','score',8], ['wellness','stress','score',8], ['wellness','batteryMax','score',15], ['wellness','batteryDrained','points',15], ['wellness','stepCount','steps',2000], ['hrv','overnightMs','ms',8], ['wellness','restingHrBpm','bpm',5]
  ]) {
    const values = (start,end) => Array.from({length:end-start},(_,i)=>
      library.garminRecovery?.[domain]?.days?.[shiftDay(anchor,-(i+start))]?.[key]).filter(Number.isFinite);
    const recent = values(1,8), baseline = values(8,29);
    if (recent.length < 4 || baseline.length < 10) continue;
    const current = average(recent), prior = average(baseline);
    if (Math.abs(current-prior) < Math.max(threshold, domain==='hrv'?prior*.15:0)) continue;
    if(key==='overnightMs'){
      const status=library.garminRecovery?.hrv?.days?.[shiftDay(anchor,-1)]?.status;
      if(['BALANCED','UNBALANCED','LOW','POOR'].includes(status)) content.recoverySummary={hrvStatus:status};
    }
    const label=recoveryMetrics[domain][key][0];
    add('recoveryShift.'+key+'.recent', label+' recent seven-day mean', current, unit);
    add('recoveryShift.'+key+'.baseline', label+' baseline mean', prior, unit);
    add('recoveryShift.'+key+'.observedChange', label+' recent minus baseline', current-prior, unit);
  }
  const recentWorkouts = data.sessions.filter(s=>s.nativeKind && s.nativeKind!=='run' && age(s.date)<14);
  content.otherWorkouts = recentWorkouts.slice(0,20).map((s,index)=>{
    const ref='w'+String(index+1).padStart(2,'0'), activity=library.activities[s.id], analytics=analyticsFor(activity);
    const sport=activity?.provider?.detail?.activityTypeDTO?.typeKey;
    add(ref+'.daysAgo','Days since the workout',age(s.date),'days');
    add(ref+'.durationS','Recorded workout duration',s.durationS,'s');
    add(ref+'.hrBpm','Average workout heart rate',s.hrBpm,'bpm');
    for(const [name,unit] of [['activityTrainingLoad','points'],['aerobicTrainingEffect','/5'],['anaerobicTrainingEffect','/5']])
      add(ref+'.'+name,'Garmin '+name,analytics[name],unit);
    return {ref,sport:typeof sport==='string'&&/^[a-zA-Z_]{2,40}$/.test(sport)?sport:s.kind};
  });
  const strength = (strengthEntries??[]).filter(s=>!s.deleted && age(s.date_key)>=0 && age(s.date_key)<14);
  if (strength.some(s=>age(s.date_key)<7))
    add('strength.sessions7d','Logged strength sessions in the last seven days',strength.filter(s=>age(s.date_key)<7).length,'count');
  const lower = strength.filter(s=>['Legs','Lower body'].includes(s.focus));
  if (lower.length) add('strength.lastLowerBodyDaysAgo','Days since logged lower-body strength',Math.min(...lower.map(s=>age(s.date_key))),'days');

  const loggedLoad = data.sessions.filter(s=>s.nativeKind && age(s.date)<28).map(s=>({
    age:age(s.date), load:analyticsFor(library.activities[s.id]).activityTrainingLoad
  }));
  const recentLoad = loggedLoad.filter(s=>s.age<7);
  if(loggedLoad.length && loggedLoad.every(s=>Number.isFinite(s.load))){
    const total = loggedLoad.reduce((sum,s)=>sum+s.load,0);
    add('load.recorded28d','Sum of recorded activity load in the last twenty-eight days',total,'points');
    if(recentLoad.length){
      const recent=recentLoad.reduce((sum,s)=>sum+s.load,0);
      add('load.recorded7d','Sum of recorded activity load in the last seven days',recent,'points');
      if(total>0 && data.sessions.some(s=>s.nativeKind&&age(s.date)>=27))
        add('load.recordedWeeklyToMonthlyRatio','Recent daily recorded load divided by the twenty-eight-day daily recorded load',4*recent/total,'ratio');
    }
  }
  if (content.goalContext.weekly) {
    const goal = data.goals.weekly;
    const counted = runs.filter(s => goal.sessionIds.includes(s.id));
    const monday = goal.weekFrom;
    const walks = candidates.filter(s => s.nativeKind==='walk' && s.date >= monday);
    let easy = 0, harder = 0;
    for (const s of counted) {
      const intent = library.coachingPreferences?.intents?.[s.id];
      const bucket=intensityBucket(s,library.activities[s.id],intent);
      if(bucket==='zoneTwo')easy+=s.distanceM??0;
      if(bucket==='quality')harder+=s.distanceM??0;
    }
    const easyM = Math.min(goal.done,Math.round(easy)), harderM = Math.min(goal.done-easyM,Math.round(harder));
    if (easyM > 0) add('goal.weekly.easyZ2Distance','Run distance tagged Zone 2 or with majority measured time in Zone 2',easyM,'m');
    if (harderM > 0) add('goal.weekly.moderateHardDistance','Run distance with a quality-session intent or mostly upper-zone time',harderM,'m');
    if (easyM+harderM > 0) add('goal.weekly.runIntensityUnspecified','Remaining running distance with other or undetermined intensity',goal.done-easyM-harderM,'m');
    if (walks.length) add('goal.weekly.nonRunMovement','Separate Garmin walking distance this week',Math.round(distance(walks)),'m');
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
