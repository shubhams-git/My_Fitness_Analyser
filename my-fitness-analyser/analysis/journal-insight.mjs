import { assertFactDirections } from '../prototypes/insight-format.js';
import { recordedWeightReport } from './report-enrichment.mjs';

export const JOURNAL_INSIGHT_VERSION = 'journal-insight-v1';
const scaleSource = { title: 'Cleveland Clinic on weight fluctuations', url: 'https://health.clevelandclinic.org/weight-fluctuations' };
const measuringSource = { title: 'NHS guide to recording weight', url: 'https://www.england.nhs.uk/wp-content/uploads/2021/06/PRN00916-how-to-record-your-weight.pdf' };
const direction = value => value < -0.1 ? 'down' : value > 0.1 ? 'up' : 'roughly flat';
const median = values => {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b), middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

function observedRate(rows) {
  if (rows.length < 5 || rows[0].daysBeforeLatest - rows.at(-1).daysBeforeLatest < 14) return null;
  const slopes = [];
  for (const [index, lhs] of rows.entries()) {
    for (const rhs of rows.slice(index + 1)) {
      const days = lhs.daysBeforeLatest - rhs.daysBeforeLatest;
      if (days >= 7) slopes.push(7 * (rhs.scaleKg - lhs.scaleKg) / days);
    }
  }
  return median(slopes);
}

export function journalInsight(pack) {
  const report = recordedWeightReport(pack);
  const facts = [...pack.content.facts], patterns = [];
  const add = (id, label, value, unit) => {
    facts.push({ id, label, value: Math.round(value * 100) / 100 || 0, unit });
  };
  const card = (id, headline, interpretation, factIds, lessonTitle, lesson, source) =>
    patterns.push({ id, headline, interpretation, factIds, lessonTitle, lesson, source });
  if (report.focus === 'coverage') return { report, facts, patterns };

  const readings = pack.content.observations;
  const lastWindow = readings.filter(row => row.daysBeforeLatest < 28);
  const earlierWindow = readings.filter(row => row.daysBeforeLatest >= 28 && row.daysBeforeLatest < 56);
  const current = observedRate(lastWindow), previous = observedRate(earlierWindow);
  const net = readings.at(-1).trendKg - readings[0].trendKg;
  const currentDirection = direction(current), previousDirection = direction(previous);
  if (current !== null && previous !== null && Math.abs(current - previous) >= 0.22) {
    add('journal.recentRate', 'Estimated weekly change in the latest four weeks', current, 'kg/week');
    add('journal.earlierRate', 'Estimated weekly change in the preceding four weeks', previous, 'kg/week');
    card('different-windows', currentDirection !== previousDirection ? 'The latest four weeks tell a different story' : 'The direction held, but the pace changed',
      'The estimated change in the latest four recorded weeks was {journal.recentRate}, compared with {journal.earlierRate} in the four weeks before that.',
      ['journal.recentRate', 'journal.earlierRate'], 'A long trend can hide a change in pace',
      'Your longer chart blends stretches that behaved differently. Comparing two windows with their own readings gives you a way to spot a change without assuming the newest pace will continue.');
  }

  const shortChanges = [];
  for (const [index, row] of lastWindow.entries()) {
    const before = lastWindow[index - 1];
    if (before && before.daysBeforeLatest - row.daysBeforeLatest <= 3)
      shortChanges.push(row.scaleKg - before.scaleKg);
  }
  const opposite = shortChanges.filter(change => Math.abs(change) >= 0.09 && Math.sign(change) !== Math.sign(net));
  const latest = readings.at(-1), before = readings.at(-2);
  const gap = before.daysBeforeLatest - latest.daysBeforeLatest;
  const comparable = lastWindow.slice(1, -1).flatMap((row, index) => {
    const earlier = lastWindow[index];
    return earlier.daysBeforeLatest - row.daysBeforeLatest === gap ? [Math.abs(row.scaleKg - earlier.scaleKg)] : [];
  });
  const typical = median(comparable);
  const latestChange = latest.scaleKg - before.scaleKg;
  const unusual = gap <= 3 && comparable.length >= 4 && Math.abs(latestChange) >= Math.max(0.5, 2 * typical);
  if (unusual) {
    add('journal.typicalChange', 'Typical absolute change between readings with the same gap', typical, 'kg');
    card('unusual-reading', 'Your latest move stands out against your own readings',
      'The latest change was {latest.change}. Across readings the same number of days apart, the typical absolute change was {journal.typicalChange}.',
      ['latest.change', 'journal.typicalChange'], 'A jump is a useful signal to recheck',
      'Fluid and food still in your system can shift a scale reading over short periods. See whether the next reading under your usual conditions stays near the new level.',
      scaleSource);
  }
  if (shortChanges.length >= 5 && opposite.length >= 2 && Math.abs(net) >= 0.3) {
    add('journal.shortMoves', 'Recent comparisons between readings at most three days apart', shortChanges.length, 'comparisons');
    add('journal.againstTrend', 'Recent short moves against the longer trend', opposite.length, 'moves');
    card('against-trend', net < 0 ? 'A falling trend can include plenty of rises' : 'A rising trend can include plenty of dips',
      'Your longer trend moved by {period.trendChange}. In the latest four weeks, {journal.againstTrend} of {journal.shortMoves} short moves went in the other direction.',
      ['period.trendChange', 'journal.againstTrend', 'journal.shortMoves'], 'Judge the direction over several readings',
      'Those reversals happened in your own log while the longer trend moved the other way. A few readings under consistent conditions give you a better basis for comparison than reacting to each change.',
      measuringSource);
  }
  if (!unusual && gap <= 3 && comparable.length >= 4 && typical >= 0.05) {
    add('journal.typicalChange', 'Typical absolute change between readings with the same gap', typical, 'kg');
    card('personal-variation', 'You have a personal reference for short-term changes',
      'The latest change was {latest.change}. Across readings the same number of days apart, your typical absolute change was {journal.typicalChange}.',
      ['latest.change', 'journal.typicalChange'], 'Compare a scale move with your own baseline',
      'Use your usual variation as a reference when the scale changes. Fluid balance and food can move a reading, so a change that persists across comparable weigh-ins carries more information.',
      scaleSource);
  }
  if (!patterns.length && current !== null) {
    card('recent-rate', Math.abs(current) <= 0.1 ? 'Recent readings show little sustained movement' : 'Your recent measurements suggest a direction',
      'Your recent readings spanned {recent.range}. The estimated change across that period was {recent.weeklyRate}.',
      ['recent.weeklyRate', 'recent.range'], 'A range and a trend answer different questions',
      'Similar timing and weighing conditions help you tell a sustained change from the difference between an early-morning reading and one later in the day.',
      measuringSource);
  }
  return { report, facts, patterns };
}

export const journalPrompt = `Find the one pattern that would most change how this member reads their weight chart. The candidates are ordered by priority. Lead with a shift between independent periods, a reading unusual for this member, or repeated short moves against the overall direction when present.
Write a short headline with no figures and up to two plain-English sentences explaining the finding. Stay under 300 characters in the interpretation. Cite each fact ID exactly once as a literal {placeholder}. The short-move count references render as bare numbers. Other references include their units. Use direct, affirmative language to tell the reader what they might have missed. Skip calculation jargon, generic motivation, and the reviewed lesson shown separately. Do not add numbers, medical advice, physiology, assumptions about fat, muscle, water, habits, or predictions. Use Australian English.`;

export function journalDraftSchema(task) {
  return { type: 'object', additionalProperties: false, required: ['pattern', 'headline', 'interpretation'], properties: {
    pattern: { type: 'string', enum: task.patterns.map(item => item.id) },
    headline: { type: 'string', maxLength: 86 }, interpretation: { type: 'string', maxLength: 320 }
  } };
}

export function validateJournalDraft(draft, task) {
  const pattern = task.patterns.find(item => item.id === draft?.pattern);
  if (!pattern || Object.keys(draft).length !== 3) throw Error('Unknown weight pattern');
  for (const [field, max] of [['headline', 86], ['interpretation', 320]]) {
    const value = draft[field];
    if (typeof value !== 'string' || !value.trim() || value.length > max || /[\r\n]/.test(value)) throw Error('Invalid weight insight text');
    const refs = [...value.matchAll(/\{([\w.]+)\}/g)].map(match => match[1]);
    if (field === 'headline' && refs.length || new Set(refs).size !== refs.length || refs.some(id => !pattern.factIds.includes(id)) ||
      field === 'interpretation' && !pattern.factIds.every(id => refs.includes(id))) throw Error('Missing or unsupported weight evidence');
    const plain = value.replace(/\{[\w.]+\}/g, '');
    if (/[{}\d<>]|https?:|\b(?:diagnos\w*|medicat\w*|calories|fat|muscle|water|fluid|hormones?|metabolism|dehydrat\w*|will lose|will gain)\b/i.test(plain))
      throw Error('Unsupported weight claim');
    assertFactDirections(value, task.facts);
  }
  return { ...pattern, headline: draft.headline.trim(), interpretation: draft.interpretation.trim() };
}
