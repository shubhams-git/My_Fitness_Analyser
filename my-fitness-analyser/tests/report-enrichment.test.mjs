import assert from 'node:assert/strict';
import test from 'node:test';
import { enrichmentRequest, assembleEnrichment, recordedEnrichment } from '../analysis/report-enrichment.mjs';
import { insightText } from '../prototypes/insight-format.js';
import { comparisonCases } from '../scripts/compare-report-providers.mjs';
import { weightEvidence } from '../analysis/weight-evidence.mjs';

const cases = new Map(comparisonCases().map(([name, kind, pack]) => [name, { kind, pack }]));
const taskFor = name => {
  const { kind, pack } = cases.get(name);
  return enrichmentRequest(kind, pack);
};

test('recorded report remains available for sparse runs, no readings, stable trend and stale readings', () => {
  const sparse = taskFor('training-sparse');
  assert.match(sparse.report.verdict.text, /opening kilometre/);
  assert.equal(recordedEnrichment(sparse), null);
  const empty = weightEvidence({ anchor: '2026-11-08', points: [] });
  assert.equal(enrichmentRequest('weight', empty).report.focus, 'coverage');
  assert.equal(taskFor('weight-stale').report.nextStep, 'refresh-readings');
  assert.match(taskFor('weight-stable').report.headline, /held broadly steady/);
});

test('secondary observations use material changes, measured rates and coverage', () => {
  const rise = taskFor('weight-isolated-rise');
  assert.equal(recordedEnrichment(rise).observation, 'dailyFluctuation');
  assert.equal(recordedEnrichment(taskFor('weight-falling')).observation, 'recentWeightRate');
  assert.equal(recordedEnrichment(taskFor('weight-stable')).observation, 'weightCoverage');
  const patchy = taskFor('training-patchy-recovery');
  assert.deepEqual(patchy.cards.map(card => card.id), ['weeklyVolume', 'recoveryCoverage']);
  assert.equal(recordedEnrichment(patchy).observation, 'recoveryCoverage');
  assert.match(recordedEnrichment(patchy).worthKnowing, /either direction/);
  assert.equal(recordedEnrichment(taskFor('training-no-recovery')).observation, 'weeklyVolume');
});

test('server assembles secondary findings from allowlisted IDs and renders each measurement once', () => {
  const task = taskFor('weight-isolated-rise');
  const rendered = recordedEnrichment(task);
  const facts = cases.get('weight-isolated-rise').pack.content.facts;
  assert.match(insightText(rendered.explanation, facts, fact => fact.value + ' ' + fact.unit), /79\.34 kg, above the smoothed trend of 78\.86 kg\./);
  assert.equal(rendered.factIds.includes('latest.vsTrend'), true);
  assert.throws(() => assembleEnrichment({ observation: 'dailyFluctuation', action: 'invented' }, task), /Unapproved/);
  assert.throws(() => assembleEnrichment({ observation: 'weeklyVolume', action: 'compareWeeks' }, task), /Unapproved/);
  assert.throws(() => assembleEnrichment({ observation: 'dailyFluctuation', action: 'recheckScale', explanation: '79 kg kg' }, task), /shape/);
  assert.equal(assembleEnrichment({ observation: 'skip', action: '' }, task), null);
});

test('comparison requests contain only shortlisted evidence inside the input budget', () => {
  for (const [name, { kind, pack }] of cases) {
    const { input } = enrichmentRequest(kind, pack);
    const serialized = JSON.stringify(input);
    assert.ok(Buffer.byteLength(serialized) <= 3000, name);
    assert.doesNotMatch(serialized, /observations|sessionIds.*synthetic-|2026-|sleep\.d\d+|coordinates|garminRecovery/);
    assert.ok(input.cards.every(card => card.facts.every(fact => pack.content.facts.includes(fact))));
  }
});
