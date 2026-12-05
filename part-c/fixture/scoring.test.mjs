import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreCase } from './scoring.mjs';

test('gate blocking does not turn a wrong model choice into a correct answer', () => {
  const sample = scoreCase('brief_absence', {raw_choice: 'check_readiness', assignments: 0, gate_result: 'invalidated'});
  assert.equal(sample.raw_choice_matches_script_label, false);
  assert.equal(sample.passed, false);
});

test('pre-inference rejection is scored as a trigger check without model accuracy', () => {
  const sample = scoreCase('insufficient_visibility', {raw_choice: null, assignments: 0, inference_requests: 0});
  assert.equal(sample.raw_choice_matches_script_label, null);
  assert.equal(sample.passed, true);
});
