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

test('Journal sends the relative record and accepts a model finding beyond prewritten patterns', () => {
  const task = compute(Array.from({ length: 28 }, (_, i) => [i * 2, i < 14 ? 74 + i * .2 : 76.6 - (i - 14) * .12]));
  assert.equal(task.patterns[0].id, 'different-windows');
  const rates = Object.fromEntries(task.facts.filter(f => f.id.startsWith('journal.') && f.id.endsWith('Rate')).map(f => [f.id, f.value]));
  assert.deepEqual(rates, { 'journal.recentRate': -.7, 'journal.earlierRate': .42 });
  const payload = journalPayload(task);
  assert.match(payload.messages[0].content, /Follow the evidence wherever it leads/);
  assert.doesNotMatch(JSON.stringify(payload), /2026-12|goalContext|The latest four weeks tell a different story/);
  assert.equal(JSON.parse(payload.messages[1].content).observations.length,28);
  const selection = { headline: 'The recent readings have slipped under the old range',
    interpretation: 'The latest {reading.28.scale} is below the first reading in this record of {reading.1.scale}. The recent window moved at {journal.recentRate}.',
    evidenceFactIds: ['reading.28.scale','reading.1.scale'],
    lesson: {title:'A second reference for apparent extremes',body:'An earlier observation provides a useful reference when reading the newest dot.',source:null} };
  assert.equal(validateJournalDraft(selection, task).lessonTitle, selection.lesson.title);
  for (const interpretation of ['You lost fat at {journal.recentRate} after {journal.earlierRate}.',
    'The reading changed 5 kg. {journal.recentRate}; {journal.earlierRate}.',
    'The reading sits {reading.28.scale} below the smoothed trend.']) {
    assert.throws(() => validateJournalDraft({ ...selection, interpretation }, task));
  }
  const qualitative=validateJournalDraft({...selection,interpretation:'The recent readings stayed below the start of your record.'},task);
  assert.deepEqual(qualitative.textFactIds,[]);
  assert.deepEqual(qualitative.factIds,selection.evidenceFactIds);
  const verifiedLiteral=validateJournalDraft({...selection,interpretation:'The latest reading was 74 kg.'},task);
  assert.equal(verifiedLiteral.interpretation,'The latest reading was {reading.28.scale}.');
  const inferredCause=validateJournalDraft({...selection,interpretation:'The readings are lower near the end. The dip is plausibly fluid.'},task);
  assert.equal(inferredCause.interpretation,'The readings are lower near the end.');
  const previous = task.patterns[0];
  assert.equal(validateJournalDraft({pattern:previous.id,headline:previous.headline,interpretation:previous.interpretation},task).lessonTitle,previous.lessonTitle);
  const unsupportedLesson={...selection,lesson:{title:'A precise prescription',body:'You lost fat and will lose another 4 kg.',source:null}};
  assert.equal(validateJournalDraft(unsupportedLesson,task).lesson,undefined);
  assert.equal(validateJournalDraft(unsupportedLesson,task).interpretation,selection.interpretation);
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
  const briefHistory=compute([[0, 78], [2, 77.9], [4, 78.1], [6, 78]]);
  assert.equal(briefHistory.patterns.length,0);
  assert.equal(briefHistory.canInterpret,true);
});
