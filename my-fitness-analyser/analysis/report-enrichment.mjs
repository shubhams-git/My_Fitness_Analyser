import Ajv from 'ajv';
import { recordedTrainingReport } from './recorded-coaching.mjs';
import { validateWeightReport, weightDirection, WEIGHT_SCHEMA } from './weight-contract.mjs';

export const ENRICHMENT_VERSION = 'report-enrichment-v3';
export const ENRICHMENT_INSTRUCTIONS = [
  'Select one secondary observation for a fitness report. The server authors all displayed text.',
  'Use the described evidence and lead to select the observation that would most improve the next decision.',
  'Prefer an actual change or a material limit on comparison over generic logging advice. When an isolated weigh-in differs sharply from both trend and ordinary variation, prefer that observation.',
  'Return JSON with the exact keys observation and action. Use the chosen observation ID and one of its action IDs.',
  'When no observation adds useful context, use observation "skip" and an empty action. Do not output prose.'
].join(' ');

export const enrichmentSchema = {
  type: 'object', additionalProperties: false, required: ['observation', 'action'],
  properties: {
    observation: { type: 'string' },
    action: { type: 'string' }
  }
};
const matchesSchema = new Ajv().compile(enrichmentSchema);

const actions = {
  inspectCoverage: 'Check which days have usable measurements before comparing the weeks.',
  compareWeeks: 'Compare your recent running volume with a typical block before changing it again.',
  recheckScale: 'Check whether the next weigh-in returns toward the trend.',
  consistentWeighIn: 'Take your next weigh-in under your usual conditions.',
  compareRecentTrend: 'Compare the next few readings with your recent trend.'
};

const measurementNotes = {
  weeklyVolume: 'Total distance can rise through more runs, longer runs, or both. Comparing run count with total distance helps distinguish those patterns.',
  recoveryCoverage: 'Averages describe the nights that were measured. When nights are missing, the average can differ from a complete week in either direction.',
  dailyFluctuation: 'A smoothed trend responds to repeated shifts in readings. A single reading can move the trend slightly while still sitting well away from it.',
  recentWeightRate: 'This weekly rate uses observed pairs of readings at least a week apart. It can differ from the chart’s smoothed trend.',
  weightCoverage: 'The chart can connect measured days to show a trend. Comparing periods is easier when each contains several actual readings.'
};

function observationCards(kind, pack, lead) {
  const cards = [];
  const facts = new Map(pack.content.facts.map(fact => [fact.id, fact]));
  const value = id => facts.get(id)?.value;
  const add = (id, explanation, ids, checks) => cards.push({
    id, explanation, facts: ids.map(id => facts.get(id)),
    actions: Object.fromEntries(checks.map(check => [check, actions[check]]))
  });
  if (kind === 'training') {
    if (lead.signal.factId === 'safety.affected') return cards;
    const recent = 'volume.28d.recent.distance', previous = 'volume.28d.previous.distance';
    const runCounts = ['volume.28d.recent.runs', 'volume.28d.previous.runs'];
    const complete = ['recent', 'previous'].every(period => {
      const source = 'volume.28d.' + period;
      return value(source + '.runs') >= 2 && value(source + '.runs') === value(source + '.distanceCoverage');
    });
    if (complete && Number.isFinite(value(recent)) && value(previous) > 0 && Math.abs(value(recent) / value(previous) - 1) >= 0.15) {
      add('weeklyVolume', 'You recorded {' + recent + '} across the recent four weeks and {' + previous +
        '} across the preceding four. This comparison describes the running in your log.',
      [recent, previous, ...runCounts], ['compareWeeks']);
    }
    const recentDays = 'recovery.hrv.recent7.overnightMsDays', priorDays = 'recovery.hrv.previous7.overnightMsDays';
    if (value(recentDays) > 0 && value(priorDays) > 0 && Math.min(value(recentDays), value(priorDays)) < 4) {
      add('recoveryCoverage', 'Overnight HRV was recorded on {' + recentDays + '} in the recent week and {' +
        priorDays + '} in the preceding week. Those averages describe the recorded nights.',
      [recentDays, priorDays], ['inspectCoverage']);
    }
    return cards;
  }
  if (lead.focus === 'coverage') return cards;
  const offset = value('latest.vsTrend'), change = value('latest.change'), deviation = value('recent.deviation');
  // Presentation heuristic for surfacing an observed outlier, independent of any health inference.
  if (Math.abs(offset) >= 0.35 && Math.abs(change) >= Math.max(0.5, 2 * deviation) &&
      Math.sign(offset) === Math.sign(change)) {
    const relation = offset > 0 ? 'above' : 'below';
    add('dailyFluctuation', 'Your latest reading was {latest.scale}, ' + relation +
      ' the smoothed trend of {latest.trend}. The next reading can help show whether the difference persists.',
    ['latest.scale', 'latest.trend', 'latest.vsTrend', 'latest.change', 'recent.deviation'], ['recheckScale', 'consistentWeighIn']);
  }
  const rate = value('recent.weeklyRate');
  if (Math.abs(rate) >= 0.1) {
    add('recentWeightRate', 'Across recent readings, weight moved ' + (rate < 0 ? 'down' : 'up') +
      ' at an estimated {recent.weeklyMagnitude}.',
    ['recent.weeklyMagnitude'], ['compareRecentTrend']);
  }
  const days = value('recent.days');
  if (days >= 4 && days < 14 && value('recent.span') >= 14) {
    add('weightCoverage', 'The last 28-day window includes weigh-ins on {recent.days}.',
      ['recent.days'], ['consistentWeighIn']);
  }
  return cards;
}

export function recordedWeightReport(pack) {
  const facts = new Map(pack.content.facts.map(fact => [fact.id, fact.value]));
  const make = (headline, explanation, focus, signalId, supportingFactIds, nextStep, advice) => validateWeightReport({
    schemaVersion: WEIGHT_SCHEMA, evidenceHash: pack.hash, headline, explanation, advice, focus, nextStep, supportingFactIds,
    factIds: [...new Set([signalId, ...supportingFactIds])],
    signal: { factId: signalId, direction: weightDirection(signalId, facts.get(signalId)) }
  }, pack);
  if (!facts.has('latest.scale') || facts.get('history.days') < 4 || facts.get('period.span') < 14) {
    return make('More recorded days will make the trend clearer.', 'There are {history.days} recorded so far.',
      'coverage', 'history.days', ['history.days'], 'keep-recording', 'Keep recording under your usual conditions.');
  }
  if (pack.content.rules.stale) {
    return make('The latest weigh-in is {latest.age} old.', 'Your previous pattern is based on {history.days}.',
      'coverage', 'history.days', ['latest.age'], 'refresh-readings', 'Take a fresh weigh-in before acting on the trend.');
  }
  const trend = facts.get('period.trendChange');
  const direction = pack.content.rules.trendDirection;
  if (direction === 'level') {
    return make('Your smoothed weight has held broadly steady.', 'The trend shifted by {period.trendDifference} across {period.span}.',
      'trend', 'period.trendChange', ['period.trendDifference', 'period.span'], 'hold-routine', 'Use the smoothed trend to review the next few readings.');
  }
  return make(`Your smoothed weight has moved ${trend < 0 ? 'down' : 'up'}.`, 'The trend shifted by {period.trendDifference} across {period.span}.',
    'trend', 'period.trendChange', ['period.trendDifference', 'period.span'], 'inspect-readings', 'Review the next few readings in the context of the longer trend.');
}

export function enrichmentRequest(kind, pack) {
  const training = kind === 'training';
  const report = training ? recordedTrainingReport(pack) : recordedWeightReport(pack);
  const lead = training ? report.verdict : report;
  const cards = observationCards(kind, pack, lead);
  return {
    report, cards,
    input: {
      kind,
      lead: training ? lead.text : lead.headline,
      leadFacts: pack.content.facts.filter(fact => lead.factIds.includes(fact.id)),
      cards
    }
  };
}

export function assembleEnrichment(response, { cards }) {
  if (!matchesSchema(response)) throw new Error('Invalid response shape');
  const { observation, action } = response;
  if (observation === 'skip' && action === '') return null;
  const card = cards.find(item => item.id === observation);
  if (!card || !Object.hasOwn(card.actions, action)) throw new Error('Unapproved observation or action');
  return {
    observation, action, explanation: card.explanation, nextCheck: card.actions[action],
    factIds: card.facts.map(fact => fact.id), worthKnowing: measurementNotes[observation]
  };
}

export function recordedEnrichment(task) {
  // The coverage caveat takes priority when it affects interpretation.
  const card = task.cards.find(item => item.id === 'recoveryCoverage') ?? task.cards[0];
  return card ? assembleEnrichment({ observation: card.id, action: Object.keys(card.actions)[0] }, task) : null;
}
