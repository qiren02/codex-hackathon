import assert from 'node:assert/strict';
import test from 'node:test';

import { createPartCWorker } from './operations.mjs';
import { StateClient } from './client.mjs';
import { fixtureInputs, world } from './fixture/inputs.mjs';
import { createFixture } from './fixture/service.mjs';
import { timedDispatch } from './timed-dispatch.mjs';
import { OperationsWorker } from './worker.mjs';
import { physicalOutcomes } from './outcomes.mjs';

async function setup(intercept) {
  const authority = createFixture();
  const client = new StateClient('http://fixture.local', {
    fetchImpl: (url, init) => intercept ? intercept(url, init, authority.fetch) : authority.fetch(url, init),
  });
  const inputs = fixtureInputs(client);
  await inputs.start('Physical outcome fixture');
  await inputs.staff(world.staff.aisha, true);
  await inputs.observe(world.timed.table_id, 0, 'occupied', 'unknown');
  await inputs.cue(world.timed.table_id, 5);
  const worker = new OperationsWorker({
    client,
    model: {choose: async () => ({choice: 'check_readiness', reason: 'Check the table.'})},
    onTimedDecision: timedDispatch({client}),
    onEvent: physicalOutcomes({client}),
  });
  await worker.poll();
  await worker.idle();
  let state = await client.state();
  const task = state.tasks[0];
  assert.ok(task, 'fixture should assign the readiness check');
  return {client, inputs, worker, task};
}

async function reportDone(client, task) {
  await client.write(`/tasks/${task.task_id}/report-done`, {
    session_id: (await client.state()).session_id, command_id: `report_${task.task_id}`,
    staff_id: task.assignee_staff_id, outcome: 'table_ready',
  });
}

test('staff report completes and frees the readiness check while later evidence resolves its physical outcome', async () => {
  const {client, inputs, worker, task} = await setup();
  await reportDone(client, task);
  let state = await client.state();
  assert.equal(state.tasks[0].status, 'completed');
  assert.equal(state.tasks[0].physical_outcome.status, 'pending');
  assert.equal(state.staff[0].committed_task_id, null);
  await worker.poll();
  await worker.idle();
  assert.equal((await client.state()).tasks[0].physical_outcome.status, 'pending');

  await inputs.observe(task.table_id, 10, 'vacant', 'ready');
  await worker.poll();
  await worker.idle();
  state = await client.state();
  assert.equal(state.tasks[0].status, 'completed');
  assert.equal(state.tasks[0].physical_outcome.status, 'resolved');
  assert.equal(state.tasks[0].physical_outcome.provenance, 'simulation');
  assert.equal(state.staff[0].committed_task_id, null);
  worker.stop();
});

test('terminal feed blocks physical resolution even with an unprocessed ready frame', async () => {
  const {client, inputs, worker, task} = await setup();
  await reportDone(client, task);
  await inputs.observe(task.table_id, 10, 'vacant', 'ready');
  const proof = (await client.state()).tables.find(table => table.table_id === task.table_id).evidence_id;
  await inputs.write('/observations', {kind: 'heartbeat', playback: 'ended', video_time_s: 11});
  await assert.rejects(inputs.write(`/tasks/${task.task_id}/resolve`, {evidence_id: proof}),
    error => error.body?.reasons.includes('evidence_not_current'));
  await worker.poll();
  await worker.idle();
  const state = await client.state();
  assert.equal(state.tasks[0].status, 'completed');
  assert.equal(state.tasks[0].physical_outcome.status, 'unresolved');
  assert.equal(state.tasks[0].physical_outcome.provenance, 'simulation');
  worker.stop();
});

test('staff report on a clearing task stays separate from later physical resolution', async () => {
  const authority = createFixture();
  const client = new StateClient('http://fixture.local', {fetchImpl: authority.fetch});
  const inputs = fixtureInputs(client);
  await inputs.start('Clearing outcome fixture');
  await inputs.staff(world.staff.aisha, true);
  await inputs.observe('tbl_01', 0, 'vacant', 'needs_clearing');
  let state = await client.state();
  const table = state.tables.find(item => item.table_id === 'tbl_01');
  await inputs.write('/decisions', {
    decision_id: 'clear_proposal_decision', kind: 'hold', status: 'ok', choice: 'propose_clear_table',
    reason: 'Table needs clearing.', evidence_ids: [table.evidence_id],
    depends_on: {table_rev: {[table.table_id]: table.table_rev}},
  });
  const proposed = await inputs.write('/actions', {
    proposal_id: 'clear_proposal', decision_id: 'clear_proposal_decision', task_type: 'clear_table',
    table_id: table.table_id, evidence_ids: [table.evidence_id], reason: 'Table needs clearing.',
    expected_outcome: {readiness: 'ready'}, depends_on: {table_rev: {[table.table_id]: table.table_rev}},
  });
  await inputs.write(`/candidates/${proposed.candidate_id}/verification`, {
    verification_id: 'clear_verification', verdict: 'supported', origin: 'test_harness',
    verifier_id: 'fixture_harness', checked_evidence_ids: [table.evidence_id],
    checked_table_rev: table.table_rev, checked_at: new Date().toISOString(),
  });
  state = await client.state();
  const candidate = state.candidates[0];
  const dependsOn = {
    table_rev: Object.fromEntries(state.tables.map(item => [item.table_id, item.table_rev])),
    ...state.stamps,
  };
  await inputs.write('/decisions', {
    decision_id: 'clear_ranking', kind: 'ranking', status: 'ok', choice: 'assign_top',
    candidate_ids: [candidate.candidate_id], items: [{candidate_id: candidate.candidate_id, rank: 1, reason: 'Only candidate.'}],
    evidence_ids: [table.evidence_id], depends_on: dependsOn,
  });
  await inputs.write(`/candidates/${candidate.candidate_id}/assign`, {
    staff_id: world.staff.aisha.staff_id, decision_id: 'clear_ranking', depends_on: dependsOn,
  });
  state = await client.state();
  const task = state.tasks[0];
  const worker = new OperationsWorker({client, model: {choose: async () => ({})}, onEvent: physicalOutcomes({client})});
  await client.write(`/tasks/${task.task_id}/report-done`, {
    session_id: state.session_id, command_id: `report_${task.task_id}`,
    staff_id: task.assignee_staff_id, outcome: 'done',
  });
  assert.equal((await client.state()).tasks[0].status, 'reported_done');

  await inputs.observe(table.table_id, 5, 'vacant', 'ready');
  await worker.poll();
  await worker.idle();
  state = await client.state();
  assert.equal(state.tasks[0].status, 'resolved');
  assert.equal(state.tasks[0].physical_outcome.status, 'resolved');
  assert.equal(state.tasks[0].physical_outcome.provenance, 'simulation');
  assert.equal(state.staff[0].committed_task_id, null);
  worker.stop();
});

test('physical outcomes retry a terminal write on the next poll after the cursor advances', async () => {
  const attempts = [];
  const {client, inputs, worker, task} = await setup((url, init, forward) => {
    if (url.pathname.endsWith('/unresolve')) {
      attempts.push(JSON.parse(init.body).command_id);
      if (attempts.length === 1) throw new Error('Write failed before commit');
    }
    return forward(url, init);
  });
  worker.stop();
  const recovery = createPartCWorker({client, model: {choose() { assert.fail('Unexpected timed inference'); }}});
  await recovery.poll();
  await recovery.idle();
  await inputs.write('/observations', {kind: 'heartbeat', playback: 'ended', video_time_s: 11});
  await recovery.poll();
  await recovery.idle();
  await reportDone(client, task);
  await recovery.poll();
  await assert.rejects(recovery.idle(), /Write failed before commit/);
  await recovery.poll();
  await recovery.idle();
  assert.equal((await client.state()).tasks[0].physical_outcome.status, 'unresolved');
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0], attempts[1]);
  recovery.stop();
});

test('a refresh backlog uses one outcome snapshot for the batch', async () => {
  const snapshot = {
    session_id: 'refresh_batch', tasks: [], candidates: [], incidents: [],
    dispatch_hold: {hold: true}, feed: {status: 'playing'},
  };
  let stateReads = 0;
  const client = {
    async state() { stateReads++; return snapshot; },
    async events() {
      return {events: Array.from({length: 100}, (_, index) => ({
        session_id: snapshot.session_id, type: 'table_evidence_refreshed', cursor: index + 1,
      }))};
    },
  };
  const worker = createPartCWorker({client, model: {}});
  await worker.poll();
  await worker.idle();
  assert.equal(stateReads, 2);
  worker.stop();
});
