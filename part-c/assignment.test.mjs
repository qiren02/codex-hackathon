import assert from 'node:assert/strict';
import test from 'node:test';
import { rankedAssignment } from './assignment.mjs';
import { StateClient } from './client.mjs';
import { contextualOperations } from './context.mjs';
import { contextWorld } from './fixture/context-world.mjs';
import { createFixture } from './fixture/service.mjs';
import { scriptedModel } from './runtime.mjs';
import { timedDispatch } from './timed-dispatch.mjs';
import { OperationsWorker } from './worker.mjs';

async function setup() {
  let now = Date.now();
  const fixture = createFixture({clock: () => ++now});
  const client = new StateClient('http://fixture.local', {fetchImpl: fixture.fetch});
  const scenario = await contextWorld(client);
  const model = scriptedModel(({facts, options}) => facts.waiting_parties.length
    ? {choice: options[1], reason: 'The waiting party needs the four-top.'}
    : {choice: options[0], reason: 'Start with the oldest pending work.'});
  const assign = rankedAssignment({client});
  const worker = new OperationsWorker({client, model,
    onEvent: contextualOperations({client, model, onRanked: assign})});
  const run = async () => {
    await worker.poll();
    await worker.idle();
    return client.state();
  };

  await scenario.markClearing('tbl_01');
  await run();
  await scenario.markClearing('tbl_02');
  await run();
  await scenario.addDemand();
  await run();
  return {client, scenario, run, assign, fixture};
}

test('releasing dispatch submits one gated attempt and leaves the clearing recommendation awaiting verification', async () => {
  const {client, scenario, run, assign} = await setup();
  const before = await client.state();
  assert.deepEqual(before.ranking.candidate_ids, ['cnd_2', 'cnd_1']);
  assert.equal(before.tasks.length, 0);

  await scenario.release();
  assert.equal((await client.state()).tasks.length, 0);
  const after = await run();
  assert.equal(after.ranking.decision_id, before.ranking.decision_id);
  assert.equal(after.tasks.length, 0);
  assert.deepEqual(after.candidates.map(candidate => candidate.status), ['pending', 'pending']);
  assert.equal(after.candidates[1].hold_reason, 'verification_required');

  const retried = await assign({state: after});
  assert.deepEqual(retried.reasons, ['verification_required']);
  await run();
  const events = await client.history(after.session_id);
  const rejected = events.filter(event => event.type === 'assign_rejected');
  assert.deepEqual(rejected.map(event => event.payload), [{
    candidate_id: 'cnd_2', staff_id: 'stf_aisha', reasons: ['verification_required'],
  }]);
});

test('fresh candidate verification dispatches F1 in order as servers become available', async () => {
  const {client, scenario, run} = await setup();
  await scenario.release();
  const released = await run();
  await scenario.inputs.fixtureVerdict('cnd_2');
  const verdict = (await client.state()).candidates[1].verification;
  await scenario.inputs.refresh(80);

  const first = await run();
  assert.equal(first.tasks.length, 1);
  const aishaTask = first.tasks[0];
  assert.equal(aishaTask.candidate_id, 'cnd_2');
  assert.equal(aishaTask.decision_id, released.ranking.decision_id);
  assert.equal(aishaTask.assignee_staff_id, 'stf_aisha');
  assert.deepEqual(aishaTask.verification, verdict);
  assert.equal(aishaTask.verification.origin, 'test_harness');
  assert.equal(aishaTask.verification.provenance, 'simulation');
  assert.notEqual(aishaTask.evidence_ids[0], verdict.checked_evidence_ids[0]);
  assert.equal(first.ranking.status, 'current');
  assert.deepEqual(first.ranking.candidate_ids, ['cnd_1']);

  await scenario.inputs.write(`/tasks/${aishaTask.task_id}/ack`, {staff_id: 'stf_aisha'});
  await scenario.inputs.fixtureVerdict('cnd_1');
  const busy = await run();
  assert.equal(busy.tasks.length, 1);
  assert.equal(busy.tasks[0].status, 'acknowledged');
  assert.equal(busy.candidates[0].status, 'pending');

  await scenario.makeBenAvailable();
  const expired = await run();
  assert.equal(expired.tasks.length, 1);
  assert.equal(expired.candidates[0].hold_reason, 'verification_required');

  await scenario.inputs.fixtureVerdict('cnd_1');
  const second = await run();
  assert.deepEqual(second.tasks.map(task => [task.candidate_id, task.assignee_staff_id, task.status]), [
    ['cnd_2', 'stf_aisha', 'acknowledged'], ['cnd_1', 'stf_ben', 'assigned'],
  ]);
  assert.equal(second.tasks[0].task_id, aishaTask.task_id);
  assert.equal(second.tasks[1].decision_id, expired.ranking.decision_id);
  assert.notEqual(second.tasks[1].verification.verification_id, busy.candidates[0].verification.verification_id);
  assert.equal(second.ranking.status, 'current');
  assert.deepEqual(second.ranking.candidate_ids, []);

  const beforeAudit = await client.history(second.session_id);
  await run();
  assert.deepEqual(await client.history(second.session_id), beforeAudit);
});

test('a demand change before commit rejects the old ranking and the current queue can recover', async () => {
  const {client, scenario, run, assign} = await setup();
  await scenario.release();
  await scenario.inputs.fixtureVerdict('cnd_2');
  const selected = await client.state();

  const [{party_id}] = selected.waiting_parties;
  await scenario.inputs.write('/host/parties', {party_id, size: 5, status: 'waiting'});
  const rejected = await assign({state: selected});
  assert.deepEqual(rejected.reasons, ['stale_decision']);
  const changed = await client.state();
  assert.equal(changed.tasks.length, 0);
  assert.equal(changed.ranking.status, 'stale');
  assert.equal(changed.candidates[1].hold_reason, 'stale_decision');

  const recovered = await run();
  assert.equal(recovered.tasks.length, 1);
  assert.notEqual(recovered.tasks[0].decision_id, selected.ranking.decision_id);
});

test('competing readiness and clearing work can reserve the sole free server only once', {timeout: 2000}, async () => {
  const {client, scenario, run, fixture} = await setup();
  await scenario.inputs.observe('tbl_03', 60, 'occupied', 'unknown');
  await run();
  await scenario.release();
  const cue = await scenario.inputs.cue('tbl_03', 75);
  await scenario.inputs.fixtureVerdict('cnd_2');

  const delayed = Promise.withResolvers();
  const committed = Promise.withResolvers();
  const racingClient = new StateClient('http://fixture.local', {fetchImpl: async (url, init) => {
    if (url.pathname === '/candidates/cnd_2/assign') {
      delayed.resolve();
      await committed.promise;
    }
    return fixture.fetch(url, init);
  }});
  const selected = await client.state();
  const clearing = rankedAssignment({client: racingClient})({state: selected});
  await delayed.promise;
  const model = scriptedModel(() => ({choice: 'check_readiness', reason: 'Inspect the departing party’s table.'}));
  const competitor = new OperationsWorker({client, model, onTimedDecision: timedDispatch({client})});
  try {
    await competitor.poll();
    await competitor.idle();
  } finally {
    committed.resolve();
  }

  assert.deepEqual((await clearing).reasons, ['stale_decision']);
  const state = await client.state();
  assert.deepEqual(state.tasks.map(task => [task.task_type, task.assignee_staff_id, task.incident_id]), [
    ['readiness_check', 'stf_aisha', cue.incident_id],
  ]);
  assert.equal(state.candidates[1].status, 'pending');
  assert.equal(state.candidates[1].hold_reason, 'stale_decision');
  assert.equal(state.staff[0].committed_task_id, state.tasks[0].task_id);
});

test('releasing a hold applied during a commit permits a fresh attempt on the same ranking', async () => {
  const {client, scenario, run, assign} = await setup();
  await scenario.release();
  await scenario.inputs.fixtureVerdict('cnd_2');
  const selected = await client.state();

  await scenario.inputs.write('/dispatch/hold', {hold: true, reason: 'Paused before assignment.'});
  assert.deepEqual((await assign({state: selected})).reasons, ['dispatch_held']);
  assert.equal((await run()).tasks.length, 0);

  await scenario.release();
  assert.equal((await client.state()).tasks.length, 0);
  const assigned = await run();
  assert.equal(assigned.tasks.length, 1);
  assert.equal(assigned.tasks[0].decision_id, selected.ranking.decision_id);
});

test('a blocked frame invalidates a clearing verdict after the view recovers', async () => {
  const {client, scenario, run} = await setup();
  const before = await client.state();
  const candidateId = before.ranking.candidate_ids[0];
  const tableId = before.candidates.find(candidate => candidate.candidate_id === candidateId).table_id;
  await scenario.inputs.fixtureVerdict(candidateId);
  await run();
  const original = (await client.state()).candidates.find(candidate => candidate.candidate_id === candidateId).verification;

  await scenario.inputs.observe(tableId, 61, 'vacant', 'needs_clearing', {blocked: true});
  await run();
  await scenario.inputs.observe(tableId, 62, 'vacant', 'needs_clearing');
  await scenario.release();
  const held = await run();
  assert.equal(held.tasks.length, 0);
  await assert.rejects(scenario.inputs.write('/candidates/' + candidateId + '/verification', {
    ...original, command_id: 'replay_old_proof_in_a_new_verdict', verification_id: 'replayed_verdict_with_old_proof',
  }), error => error.body?.reasons.includes('invalid_verification'));
  await scenario.inputs.fixtureVerdict(candidateId);
  const assigned = await run();
  assert.equal(assigned.tasks.length, 1);
  assert.notEqual(assigned.tasks[0].verification.verification_id, original.verification_id);
});
