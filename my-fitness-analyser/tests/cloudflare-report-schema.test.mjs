import assert from 'node:assert/strict';
import test from 'node:test';
import Ajv from 'ajv';
import { comparisonCases } from '../scripts/compare-report-providers.mjs';
import { checkProse, hardSchemaRequest } from '../scripts/probe-cloudflare-reports.mjs';

test('Cloudflare gets high reasoning, an embedded full schema, and a compatible decoder schema', () => {
  for (const [name, kind, pack] of comparisonCases()) {
    const { body, schema, view } = hardSchemaRequest(kind, pack);
    assert.equal(body.reasoning_effort, 'high', name);
    assert.equal(body.response_format.json_schema.strict, true, name);
    assert.ok(body.messages[0].content.endsWith(JSON.stringify(schema)), name);
    assert.match(body.messages[1].content, /high effort/, name);
    assert.doesNotMatch(JSON.stringify(body.response_format), /uniqueItems/, name);
    assert.doesNotMatch(body.messages[1].content, /2026-|overnightMs\.d\d+|garminRecovery/, name);
    const validate = new Ajv().compile(schema);
    assert.equal(validate({ fabricated: true }), false, name);
    if (kind === 'training') {
      assert.deepEqual(schema.properties.verdict.properties.signalFactId.enum, view.content.facts.map(fact => fact.id));
      assert.ok(view.content.facts.length < 80, name);
    } else {
      assert.equal(schema.properties.factIds.uniqueItems, true);
    }
  }
});

test('report review catches repeated units, signed phrasing, invented notes and repeated comparisons', () => {
  const claim = (factId, explanation) => ({ signal: { factId }, explanation });
  const valid = claim('comparison.s01.paceChange', 'The run was faster by {comparison.s01.paceDifference}.');
  assert.equal(checkProse({ verdict: valid, findings: [] }).verdict, valid);
  assert.throws(() => checkProse(claim('latest.change', '{latest.change} kg')), /Unit repeated/);
  assert.throws(() => checkProse(claim('s01.paceSPerKm', '{s01.paceSPerKm}\u202fs/km')), /Unit repeated/);
  assert.throws(() => checkProse(claim('latest.change', '{latest.change} lower')), /Signed measurement/);
  assert.throws(() => checkProse(claim('recent.weeklyRate', 'The weekly loss is {recent.weeklyRate}.')), /Signed measurement/);
  assert.throws(() => checkProse({ ...valid, worthKnowing: 'An unsupported 20 percent.' }), /numerical claim/);
  assert.throws(() => checkProse({ ...valid, worthKnowing: 'It can add a kilogram overnight.' }), /numerical claim/);
  assert.throws(() => checkProse({ verdict: valid, findings: [claim('comparison.s01.baselinePace', 'Same comparison.')] }), /Repeated finding/);
});
