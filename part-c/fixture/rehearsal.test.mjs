import assert from 'node:assert/strict';
import test from 'node:test';
import { StateClient } from '../client.mjs';
import { createFixture } from './service.mjs';
import { rehearseIntegratedDemo } from './rehearsal.mjs';

test('integrated rehearsal scores timed holds, paired ranking, reassignment, outcomes, and owner summary', async () => {
  const fixture = createFixture();
  const client = new StateClient('http://fixture.local', {fetchImpl: fixture.fetch});
  const record = await rehearseIntegratedDemo({client});

  assert.deepEqual(record.timed.slice(0, 2).map(item => [item.name, item.observed.raw_choice, item.observed.assignments]), [
    ['supported_departure', 'check_readiness', 1],
    ['brief_absence', 'wait', 0],
  ]);
  const reset = record.timed.find(item => item.name === 'reset_underway');
  assert.equal(reset.observed.inference_requests, 0);
  assert.deepEqual(reset.observed.trigger_rejections, ['unsupported_cue']);
  assert.deepEqual(reset.observed.gate_rejections, []);
  assert.equal(record.timing.measured_delivery_runs, 0);
  assert.equal(record.timing.timed_fixture_cases, 2);
  assert.equal(record.timed[0].outcome_counts.wrong, null);
  assert.equal(reset.observed.clearing_task.task_id, record.staff.first_task_after_reassignment.task_id);
  assert.equal(reset.observed.clearing_task.status, 'acknowledged');
  assert.equal(reset.observed.clearing_task.assignee_staff_id, 'stf_aisha');
  assert.equal(record.timed.find(item => item.name === 'insufficient_visibility').observed.inference_requests, 0);
  assert.ok(record.timed.every(item => !item.observed.model_inputs_include_labels));
  assert.ok(record.timed.every(item => item.timing.sample_count === 0 && item.timing.three_second_goal_met === null));

  assert.equal(record.rankings.f1.first_table, 'tbl_02');
  assert.equal(record.rankings.f1b.first_table, 'tbl_01');
  assert.equal(record.rankings.f1.verification_gate.tasks_before_supported_verdict, 0);
  assert.ok(record.rankings.f1.verification_gate.rejected_for.includes('verification_required'));
  assert.equal(record.staff.first_assignee, 'stf_aisha');
  assert.equal(record.staff.next_assignee, 'stf_ben');
  assert.equal(record.staff.no_eligible_server.eligible_servers, 0);
  assert.equal(record.staff.no_eligible_server.new_assignments, 0);
  assert.equal(record.staff.first_task_after_reassignment.status, 'acknowledged');
  assert.equal(record.outcomes.staff_report.status, 'reported_done');
  assert.equal(record.outcomes.physical.status, 'resolved');
  assert.notEqual(record.outcomes.staff_report.outcome, record.outcomes.physical.status);
  assert.equal(record.completed_t1_outcome.staff_report.outcome, 'table_ready');
  assert.equal(record.completed_t1_outcome.physical.status, 'resolved');
  assert.equal(record.owner.full.status, 'available');
  assert.equal(record.owner.sparse.status, 'insufficient_evidence');
  assert.ok(record.evidence_gaps.includes('footage_triggered_delivery_unverified'));
  assert.ok(record.evidence_gaps.includes('paired_human_comparison_unverified'));
});
