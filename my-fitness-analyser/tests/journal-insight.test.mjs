import assert from 'node:assert/strict';
import test from 'node:test';
import { weightEvidence } from '../analysis/weight-evidence.mjs';
import { journalInsight, validateJournalDraft } from '../analysis/journal-insight.mjs';
import { journalPayload } from '../cloud/openrouter-analysis.mjs';

const anchor = '2026-12-18', now = Date.parse(anchor);
const points = rows => rows.map(([daysAgo, kg]) => ({
  date: new Date(now - daysAgo * 86400000).toISOString().slice(0, 10), kg, readings: 1
})).reverse();
const compute = rows => journalInsight(weightEvidence({ anchor, points: points(rows) }));

test('Journal finds a reversal between independent covered windows and sends only the verified shortlist', () => {
  const task = compute(Array.from({ length: 28 }, (_, i) => [i * 2, i < 14 ? 74 + i * .2 : 76.6 - (i - 14) * .12]));
  assert.equal(task.patterns[0].id, 'different-windows');
  const rates = Object.fromEntries(task.facts.filter(f => f.id.startsWith('journal.') && f.id.endsWith('Rate')).map(f => [f.id, f.value]));
  assert.deepEqual(rates, { 'journal.recentRate': -.7, 'journal.earlierRate': .42 });
  const payload = journalPayload(task);
  assert.match(payload.messages[0].content, /independent periods/);
  assert.doesNotMatch(JSON.stringify(payload), /2026-12|daysBeforeLatest|observations|goalContext/);
  const pattern = task.patterns[0];
  const selection = { pattern: pattern.id, headline: 'The chart has changed direction',
    interpretation: 'The recent estimate was {journal.recentRate}. The earlier window was {journal.earlierRate}.' };
  assert.equal(validateJournalDraft(selection, task).lessonTitle, pattern.lessonTitle);
  for (const interpretation of ['You lost fat at {journal.recentRate} after {journal.earlierRate}.',
    'It was {journal.recentRate}.', 'The reading changed 5 kg. {journal.recentRate}; {journal.earlierRate}.']) {
    assert.throws(() => validateJournalDraft({ ...selection, interpretation }, task));
  }
});

test('Journal compares an unusual reading with the member’s own same-gap history', () => {
  const task = compute(Array.from({ length: 13 }, (_, i) => [i * 2, i === 0 ? 78.8 : 77 + i * .12]));
  const pattern = task.patterns.find(item => item.id === 'unusual-reading');
  assert.ok(pattern);
  assert.equal(task.facts.find(f => f.id === 'journal.typicalChange').value, .12);
  assert.equal(pattern.source.title, 'Cleveland Clinic on weight fluctuations');
  assert.ok(compute(Array.from({ length: 13 }, (_, i) => [i * 2, 77 + i * .12])).patterns
    .find(item => item.id === 'personal-variation'));
  assert.equal(compute([[0, 78], [30, 77], [60, 79]]).patterns.length, 0);
});
