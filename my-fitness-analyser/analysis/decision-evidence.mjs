import { distanceAxis } from '../prototypes/activity-analysis.js';
import { weekStart, shiftDay } from '../prototypes/goal-model.js';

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

export function addCoachingDecisionEvidence(content, { library, data, anchor, selected, classifications, add }) {
  const candidates = data.sessions.filter(s => classifications.has(s.id) && s.date <= anchor);
  const runs = candidates.filter(s => classifications.get(s.id) === 'run');
  const refsById = new Map(selected.map((s, i) => [s.id, content.sessions[i].ref]));
  const facts = new Map(content.facts.map(fact => [fact.id, fact]));
  for (const [index, session] of selected.entries()) {
    const row = content.sessions[index];
    row.kind = classifications.get(session.id);
    if (row.kind !== 'run' || session.distanceM < 3000) continue;
    const [first, second] = halfMeasurements(library.activities[session.id]);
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
  const finishes = content.sessions.filter(s => s.kind === 'run' && facts.get(s.ref + '.splitChange')?.value < 0);
  if (finishes.length) add('pattern.fasterFinishes', 'Detailed runs that finished faster than they opened', finishes.length, 'count', finishes.map(s => s.ref));
  const checked = runs.filter(s => s.checkinComplete).length;
  add('history.checkedRuns', 'Classified runs with a complete check-in', checked, 'count');

  const monday = weekStart(anchor);
  for (const [name, from, through] of [['current', monday, anchor], ['previous', shiftDay(monday, -7), shiftDay(monday, -1)]]) {
    const week = candidates.filter(s => s.date >= from && s.date <= through);
    if (!week.length) continue;
    for (const [kind, suffix] of [['run', 'runDistance'], ['walk-like', 'walkLikeDistance']]) {
      const group = week.filter(s => classifications.get(s.id) === kind);
      if (name === 'previous' && kind === 'run' && !group.length) continue;
      add('calendarWeek.' + name + '.' + suffix, name + ' calendar week ' + kind + ' distance', distance(group), 'm');
    }
  }
  if (content.goalContext.weekly) {
    const goal = data.goals.weekly;
    const counted = candidates.filter(s => goal.sessionIds.includes(s.id));
    const runOnly = distance(counted.filter(s => classifications.get(s.id) === 'run'));
    const walkLike = counted.filter(s => classifications.get(s.id) === 'walk-like');
    add('goal.weekly.walkLikeCurrent', 'Weekly goal distance classified as walk-like', distance(walkLike), 'm',
      walkLike.map(s => refsById.get(s.id)).filter(Boolean));
    add('goal.weekly.runOnlyCurrent', 'Weekly goal distance classified as running', runOnly, 'm');
    if (goal.done > 0) add('goal.weekly.runShare', 'Share of weekly goal progress classified as running', runOnly / goal.done * 100, '%');
    if (goal.daysLeft > 0) add('goal.weekly.neededPerDay', 'Remaining distance per day after today', goal.remaining / goal.daysLeft, 'm');
  }
  const event = library.coachingPreferences?.event;
  const daysAway = Math.round((Date.parse(event?.date) - Date.parse(anchor)) / 86400000);
  if (daysAway >= 0 && Number.isFinite(event?.distanceM)) {
    content.goalContext.event = { distanceM: event.distanceM, daysAway };
    add('goal.event.distance', 'Upcoming event distance', event.distanceM, 'm');
    add('goal.event.daysAway', 'Days until the event', daysAway, 'days');
  }
  const pain = content.sessions.slice(0, 3).filter(s => s.discomfort === 'mild' || s.discomfort === 'affected');
  if (pain.length) add('safety.recentDiscomfort', 'Recent sessions with reported discomfort', pain.length, 'count', pain.map(s => s.ref));
  content.coachingDecision = pain.length || facts.has('safety.affected') ? 'pain' :
    daysAway >= 0 && daysAway <= 14 && content.goalContext.event ? 'event' :
    content.goalContext.weekly?.status === 'active' ? 'weekly' : 'pattern';
}
