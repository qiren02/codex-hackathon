import assert from 'node:assert/strict';
import test from 'node:test';
import { timedMeasurement } from './timing.mjs';

test('three-second delivery uses the matching browser render, independently of assignment expiry', () => {
  const iso = offset => new Date(1_700_000_000_000 + offset).toISOString();
  const state = {session_id: 'active', decisions: [], tasks: [{
    task_id: 'task', task_type: 'readiness_check', incident_id: 'cue', assigned_at: iso(400), assignee_staff_id: 'aisha',
  }]};
  const events = [{
    type: 'likely_departure', committed_at: iso(300),
    payload: {incident_id: 'cue', cue_started_at: iso(0), expires_at: iso(20_300)},
  }];
  const render = {task_id: 'task', mode: 'fixture_browser', incident_id: 'cue'};
  const unmatched = timedMeasurement(state, events, [
    {...render, session_id: 'old', selected_staff_id: 'aisha', at: iso(1_000)},
    {...render, session_id: 'active', selected_staff_id: 'aisha', at: iso(5)},
    {...render, session_id: 'active', selected_staff_id: '', at: iso(800)},
    {...render, session_id: 'active', selected_staff_id: 'ben', at: iso(900)},
  ]);
  assert.equal(unmatched.cue_to_render_ms, null);
  assert.equal(unmatched.three_second_goal_met, null);
  assert.equal(unmatched.assigned_before_expiry, true);
  const matched = timedMeasurement(state, events, [
    {...render, session_id: 'active', selected_staff_id: 'aisha', at: iso(3_005)},
  ]);
  assert.equal(matched.cue_started_at, iso(0));
  assert.equal(matched.cue_committed_at, iso(300));
  assert.equal(matched.cue_to_commit_ms, 400);
  assert.equal(matched.cue_commit_to_assignment_ms, 100);
  assert.equal(matched.cue_to_render_ms, 3_005);
  assert.equal(matched.three_second_goal_met, false);
  assert.equal(matched.assigned_before_expiry, true);
});
