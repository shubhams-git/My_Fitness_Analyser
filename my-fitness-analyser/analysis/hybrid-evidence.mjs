import { shiftDay, weekStart } from '../prototypes/goal-model.js';
import { recoveryMetrics, recoveryValues } from '../prototypes/garmin-recovery.mjs';
import { scheduleRows } from '../prototypes/hybrid-plan.js';

const priorities = new Set(['body-composition', 'core', 'leg-strength', 'shoulders-and-back',
  'aerobic-base', 'arms', 'continuous-endurance', 'strength-maintenance', 'recovery']);
const groups = new Map([
  ['legs', /quad|leg|hip|thigh|glute|hamstring|calv|calf|posterior|adductor|abductor|ankle/i],
  ['core', /core|trunk|abs|abdominal/i], ['back', /back|latissimus/i],
  ['shoulders', /shoulder|delt/i], ['chest', /chest|pectoral/i], ['arms', /arm|bicep|tricep/i]
]);
const groupOf = name => [...groups].find(([, test]) => test.test(name))?.[0] ?? 'other';
const age = (anchor, date) => (Date.parse(anchor) - Date.parse(date)) / 86400000;
const round = (n, max) => Number.isFinite(n) && n >= 0 && n <= max ? Math.round(n * 10) / 10 : undefined;
const sum = numbers => numbers.reduce((total, n) => total + n, 0);

// Compare a clearly labelled resistance and rep count only within one movement.
// Assistance, holds, different loads and unchecked rows cannot establish this comparison.
function repeatedLift(strength, analysis, group, add) {
  const latest = new Map();
  for (const s of [...strength].reverse()) {
    if (analysis[s.id]?.status !== 'reviewed' || s.status !== 'done') continue;
    for (const e of analysis[s.id].exercises) {
      const best = new Map();
      for (const set of e.sets) {
        if (!set.checked || !['external', 'per-hand'].includes(set.kind) ||
            !(set.kg > 0 && set.kg <= 600) || !(set.reps > 0 && set.reps <= 100)) continue;
        const key = JSON.stringify([e.id, set.kind, set.kg]);
        best.set(key, Math.max(best.get(key) ?? 0, set.reps));
      }
      for (const [key, reps] of best) {
        if (!latest.has(key)) {
          latest.set(key, { date: s.date, reps });
          continue;
        }
        const current = latest.get(key);
        if (current.date === s.date) continue;
        add('plan.repeat.latest', 'Best reps at matched load · latest', current.reps, 'count');
        add('plan.repeat.previous', 'Best reps at matched load · earlier', reps, 'count');
        return { region: group(e.id), comparison: 'same exercise and recorded load on separate days' };
      }
    }
  }
}

function wellnessFacts(library, anchor, add) {
  for (const [domain, key] of [['sleep', 'sleepS'], ['hrv', 'overnightMs'], ['wellness', 'stepCount']]) {
    const days = library.garminRecovery?.[domain]?.days;
    if (!days) continue;
    const samples = Array.from({ length: 14 }, (_, daysAgo) => ({
      daysAgo, value: recoveryValues(domain, days[shiftDay(anchor, -daysAgo)])?.[key]
    })).filter(s => Number.isFinite(s.value));
    if (!samples.length) continue;
    const [label, unit] = recoveryMetrics[domain][key], ref = 'wellness.' + key;
    const latest = samples[0], week = samples.filter(s => s.daysAgo > 0 && s.daysAgo <= 7);
    add(ref + '.latest', label + (key === 'stepCount' && !latest.daysAgo ? ' so far today' : ' · latest'), latest.value, unit);
    add(ref + '.daysAgo', label + ' · age of latest reading', latest.daysAgo, 'days');
    if (!week.length) continue;
    add(ref + '.week', label + ' · prior seven days', Math.round(sum(week.map(s => s.value)) / week.length), unit);
    add(ref + '.samples', label + ' · days contributing to mean', week.length, 'days');
  }
}

// Stride names, workout notes, raw set inputs, dates and IDs are never provider inputs.
export function appendHybridEvidence(content, { hybrid, library, data, anchor, add }) {
  wellnessFacts(library, anchor, add);
  if (!hybrid?.plan) return;
  const { plan, logs = {}, analysis = {} } = hybrid;
  const monday = weekStart(anchor), sunday = shiftDay(monday, 6), since = shiftDay(anchor, -13);
  const rows = scheduleRows(plan, logs, data.sessions, anchor);
  const sessions = new Map(plan.weeks.flatMap(w => w.days.flatMap(d => d.sessions.map(s => [s.id, s]))));
  const week = rows.filter(s => s.date >= monday && s.date <= sunday);
  const recent = rows.filter(s => s.date >= since && s.date <= anchor && ['done', 'recorded', 'partial'].includes(s.status));
  const group = id => groupOf(plan.exercises[id]?.group);
  const describe = row => {
    const session = sessions.get(row.id);
    const detail = { dayOffset: -age(anchor, row.date), type: row.type, status: row.status,
      ...(row.optional ? { optional: true } : {}) };
    if (row.type === 'strength') {
      const sets = {};
      for (const e of plan.templates[session.templateId].exercises) {
        const region = group(e.exerciseId);
        sets[region] = (sets[region] || 0) + e.sets;
      }
      detail.plannedSets = sets;
    }
    if (row.type === 'run') {
      detail.plannedM = Math.round(session.distanceKm * 1000);
      if (['easy', 'long', 'race', 'tempo', 'intervals'].includes(session.kind)) detail.kind = session.kind;
    }
    if (['cardio', 'conditioning'].includes(row.type)) detail.plannedMinutes = session.minutes;
    return detail;
  };
  const counts = s => s.type !== 'rest' && !s.optional;
  const due = week.filter(s => counts(s) && s.date <= anchor);
  const confirmed = rows => rows.filter(s => s.status === 'done').length;
  const watch = due.filter(s => s.status === 'recorded').length;
  const strength = recent.filter(s => s.type === 'strength');
  const complete = strength.filter(s => s.status === 'done');
  const reviewed = new Map();
  for (const s of strength) {
    if (analysis[s.id]?.status !== 'reviewed') continue;
    const sets = {};
    for (const e of analysis[s.id].exercises) {
      const checked = e.sets.filter(set => set.checked).length, region = group(e.id);
      if (checked) sets[region] = (sets[region] || 0) + checked;
    }
    reviewed.set(s.id, sets);
  }
  const trainingPlan = {
    phase: hybrid.phase === 'hybrid' ? 'hybrid' : 'running',
    priorities: (hybrid.priorities ?? []).filter(p => priorities.has(p)),
    repeatedLift: repeatedLift(strength, analysis, group, add),
    week: week.slice(0, 28).map(describe),
    recent: recent.slice(-42).reverse().map(row => {
      const log = logs[row.id], detail = describe(row);
      const entry = { ...detail, effortOutOfTen: round(log?.rpe, 10),
        durationMinutes: round(log?.durationMin ?? log?.actualMinutes, 720) };
      if (row.type === 'run') {
        const answers = log?.runCheckin?.answers;
        if (['none', 'mild', 'affected'].includes(answers?.discomfort)) entry.discomfort = answers.discomfort;
        if (['sentences', 'phrases', 'few-words'].includes(answers?.breathing)) entry.breathing = answers.breathing;
        if (['plenty', 'right', 'limit'].includes(answers?.finish)) entry.finish = answers.finish;
        if (entry.discomfort == null && ['knee', 'shin', 'achilles'].some(k => round(log?.painDuring?.[k], 10) > 0))
          entry.discomfort = 'reported';
      }
      if (row.type === 'strength') {
        entry.checkedSets = row.checked;
        if (reviewed.has(row.id)) entry.reviewedSetsByGroup = reviewed.get(row.id);
      }
      if (row.type === 'run' && round(log?.actualDistanceKm, 150) != null)
        entry.loggedM = Math.round(log.actualDistanceKm * 1000);
      return entry;
    })
  };
  content.trainingPlan = trainingPlan;
  if (week.length) {
    add('plan.required', 'Required sessions this week', week.filter(counts).length, 'count');
    add('plan.due', 'Required sessions through today', due.length, 'count');
    add('plan.completed', 'Confirmed required sessions through today', confirmed(due), 'count');
    if (watch) add('plan.recorded', 'Same-day Garmin matches awaiting confirmation', watch, 'count');
    if (hybrid.planTargetM > 0) add('plan.running', 'Required running in Stride this week', hybrid.planTargetM, 'm');
    if (hybrid.optionalM > 0) add('plan.optional', 'Optional running in Stride this week', hybrid.optionalM, 'm');
  }
  if (hybrid.blockStart && hybrid.blockStart > anchor)
    add('plan.blockIn', 'Until the running block', age(hybrid.blockStart, anchor), 'days');
  add('plan.strength14d', 'Completed strength sessions in fourteen days', complete.length, 'count');
  if (complete.length)
    add('plan.lastStrength', 'Since the last completed strength session', Math.min(...complete.map(s => age(anchor, s.date))), 'days');
  if (reviewed.size) {
    const byGroup = {};
    for (const sets of reviewed.values()) {
      for (const [region, count] of Object.entries(sets)) byGroup[region] = (byGroup[region] || 0) + count;
    }
    add('plan.sets14d', 'Checked sets in analysed workouts over fourteen days', sum(Object.values(byGroup)), 'count');
    for (const [region, count] of Object.entries(byGroup))
      add('plan.sets14d.' + region, 'Reviewed sets · ' + region, count, 'count');
  }
  const next = trainingPlan.week.find(s => s.dayOffset >= 0 && ['planned', 'partial'].includes(s.status) && !s.optional);
  if (next?.plannedSets) add('plan.nextSets', 'Planned working sets for the next lift', sum(Object.values(next.plannedSets)), 'count');
  if (next?.plannedM) add('plan.nextRun', 'Distance for the next scheduled run', next.plannedM, 'm');
  const discomfort = trainingPlan.recent.filter(s => s.type === 'run' && s.dayOffset >= -3 &&
    ['mild', 'affected', 'reported'].includes(s.discomfort));
  if (discomfort.length && content.coachingDecision !== 'pain') {
    add('safety.recentDiscomfort', 'Recent Stride runs with reported discomfort', discomfort.length, 'count');
    content.coachingDecision = 'pain';
  }
  if (trainingPlan.phase === 'hybrid' && !['pain', 'event'].includes(content.coachingDecision))
    content.coachingDecision = 'hybrid';
}
