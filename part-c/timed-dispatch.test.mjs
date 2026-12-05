import assert from 'node:assert/strict';
import test from 'node:test';

import { StateClient } from './client.mjs';
import { createPartCWorker } from './operations.mjs';
import { fixtureInputs, world } from './fixture/inputs.mjs';
import { createFixture } from './fixture/service.mjs';
import { staffRows } from './fixture/surface.mjs';
import { createModel } from './openai-decisions.mjs';
import { scriptedModel } from './runtime.mjs';
import { timedDispatch } from './timed-dispatch.mjs';
import { OperationsWorker } from './worker.mjs';

const { timed, staff } = world;
const reason = 'A server can check whether this table is ready.';
const readiness = { choice: 'check_readiness', reason };

async function setup({ intercept, available = true, hold = false } = {}) {
  let now = Date.parse('2026-12-04T04:00:00Z');
  const clock = () => now;
  const authority = createFixture({ clock });
  const client = new StateClient('http://fixture.local', {
    fetchImpl: (url, init) => intercept ? intercept(url, init, authority.fetch) : authority.fetch(url, init),
  });
  const inputs = fixtureInputs(client);
  await inputs.start('Timed readiness fixture', hold);
  await inputs.staff(staff.aisha, available);
  await inputs.observe(timed.table_id, timed.start.time, timed.start.occupancy, timed.start.readiness);
  const cue = await inputs.cue(timed.table_id, timed.cue.time, { cue_started_at: new Date(now).toISOString() });
  const worker = ({ choose = () => readiness, model = scriptedModel(choose), onEvent } = {}) => new OperationsWorker({
    client,
    clock,
    model,
    onEvent,
    onTimedDecision: timedDispatch({ client, clock }),
  });
  return { client, inputs, cue, worker, clock, advance: ms => { now += ms; } };
}

async function run(worker) {
  await worker.poll();
  await worker.idle();
}

test('an unlisted Decisions answer is audited and cannot dispatch a readiness check', async () => {
  const {client, worker} = await setup();
  const model = createModel({env: {OPENAI_API_KEY: 'fixture-key'}, fetchImpl: async () => Response.json({
    answers: [{type: 'choice', name: 'next_action', choice: 'clear_table', details: 'private diagnostic'}],
  })});
  await run(worker({model}));

  const state = await client.state();
  const [decision] = state.decisions;
  assert.equal(decision.status, 'invalid');
  assert.equal(decision.model_output.raw_choice, 'clear_table');
  assert.deepEqual(decision.model_output.raw_response, {choice: 'clear_table', source: 'openai_decisions'});
  assert.equal(state.candidates.length, 0);
  assert.equal(state.tasks.length, 0);
});

test('a fresh supported choice reserves one server for a neutral readiness check', async () => {
  const { client, cue, worker, advance } = await setup();
  let modelCalls = 0;
  await run(worker({ choose() {
    modelCalls++;
    advance(250);
    return readiness;
  } }));

  const state = await client.state();
  const [incident] = state.incidents;
  const [decision] = state.decisions;
  const [candidate] = state.candidates;
  const rows = staffRows(state, staff.aisha.staff_id);
  assert.equal(modelCalls, 1);
  assert.equal(rows.length, 1);
  const [task] = rows;
  assert.deepEqual({
    type: task.task_type,
    table: task.table_label,
    actionable: task.actionable,
    reason: task.reason,
    candidate: task.candidate_id,
    incident: task.incident_id,
    decision: task.decision_id,
    verification: task.verification,
  }, {
    type: 'readiness_check',
    table: 'T1',
    actionable: true,
    reason,
    candidate: candidate.candidate_id,
    incident: cue.incident_id,
    decision: decision.decision_id,
    verification: null,
  });
  assert.ok(task.evidence_ids.includes(incident.evidence_id));
  assert.equal(state.staff[0].committed_task_id, task.task_id);
  assert.equal(decision.commit_result, 'assigned');

  const { events } = await client.events(state.session_id, 0);
  const departure = events.find(event => event.type === 'likely_departure');
  assert.equal(departure.provenance, 'simulation');
  assert.equal(departure.payload.incident_id, task.incident_id);
  assert.equal(departure.received_at, '2026-12-04T04:00:00.000Z');
  assert.equal(decision.model_output.raw_response.source, 'scripted_fixture');
  assert.equal(decision.model_output.started_at, '2026-12-04T04:00:00.000Z');
  assert.equal(decision.model_output.responded_at, '2026-12-04T04:00:00.250Z');
  assert.equal(task.assigned_at, '2026-12-04T04:00:00.250Z');
  assert.equal(cue.expires_at, '2026-12-04T04:00:20.000Z');
});

test('a wait and a response after the deadline remain decisions without proposals', async t => {
  for (const variant of ['wait', 'late']) {
    await t.test(variant, async () => {
      const { client, worker, advance } = await setup({
        intercept(url, init, forward) {
          assert.notEqual(url.pathname, '/actions');
          return forward(url, init);
        },
      });
      await run(worker({ choose() {
        if (variant === 'wait') return { choice: 'wait', reason: 'The guests may return.' };
        advance(20_000);
        return readiness;
      } }));
      const state = await client.state();
      assert.equal(state.decisions[0].choice, variant === 'wait' ? 'wait' : null);
      assert.equal(state.decisions[0].status, variant === 'wait' ? 'ok' : 'late');
      assert.equal(state.candidates.length, 0);
      assert.equal(staffRows(state).length, 0);
      if (variant === 'late') assert.equal(state.incidents[0].status, 'expired');
    });
  }
});

test('Part A rejects a check when the guest returns or evidence stops supporting it', async t => {
  const cases = [
    ['guest returned', 'invalidated', async ({ client, inputs, cue }) => {
      await inputs.observe(timed.table_id, 8, 'occupied', 'unknown');
      const [table] = (await client.state()).tables;
      await inputs.write('/observations', {
        kind: 'likely_departure_invalidated',
        invalidates_observation_id: cue.observationId,
        table_id: timed.table_id,
        video_time_s: 8,
        evidence_id: table.evidence_id,
        reason: 'seated_person_returned',
      });
    }],
    ['view blocked', 'evidence_not_current', ({ inputs }) =>
      inputs.observe(timed.table_id, 8, 'occupied', 'unknown', { blocked: true })],
    ['cue evidence stale despite a fresh table frame', 'evidence_not_current', ({ inputs }) =>
      inputs.observe(timed.table_id, 21, 'occupied', 'unknown')],
  ];
  for (const [label, rejection, update] of cases) {
    await t.test(label, async () => {
      const fixture = await setup();
      await run(fixture.worker({ async choose() {
        await update(fixture);
        return readiness;
      } }));
      const state = await fixture.client.state();
      assert.equal(state.decisions[0].commit_result, rejection);
      assert.equal(state.candidates.length, 0);
      assert.equal(staffRows(state).length, 0);
    });
  }
});

test('Part A holds a timed check when dispatch is held or no eligible server is available', async t => {
  await t.test('operator hold', async () => {
    const { client, worker } = await setup({ hold: true });
    await run(worker());
    const state = await client.state();
    assert.equal(state.decisions[0].commit_result, 'dispatch_held');
    assert.equal(state.candidates.length, 1);
    assert.equal(state.candidates[0].status, 'pending');
    assert.equal(state.candidates[0].hold_reason, 'dispatch_held');
    assert.equal(staffRows(state).length, 0);
  });
  await t.test('server unavailable', async () => {
    const { client, worker } = await setup({ available: false });
    await run(worker());
    const state = await client.state();
    assert.equal(state.decisions[0].commit_result, 'pending');
    assert.equal(state.candidates[0].hold_reason, 'no_eligible_staff');
    assert.equal(staffRows(state).length, 0);
  });
});

test('Part A checks expiry and staff availability again inside the action write', async t => {
  for (const variant of ['expired', 'staff_unavailable']) {
    await t.test(variant, async () => {
      const { client, inputs, worker, advance } = await setup({
        async intercept(url, init, forward) {
          if (url.pathname === '/actions') {
            if (variant === 'expired') advance(20_000);
            else await inputs.write(`/staff/${staff.aisha.staff_id}/availability`, { available: false });
          }
          return forward(url, init);
        },
      });
      await run(worker());
      const state = await client.state();
      assert.equal(state.decisions[0].status, 'ok');
      assert.equal(state.decisions[0].commit_result, variant === 'expired' ? 'expired' : 'pending');
      const {events} = await client.events(state.session_id, 0);
      assert.ok(events.some(event => event.type.endsWith('_rejected') && event.payload.reasons.includes(variant)));
      assert.equal(staffRows(state).length, 0);
    });
  }
});

test('an unrelated table, demand and staff revision leaves the check eligible', async () => {
  const { client, inputs, worker } = await setup();
  await run(worker({ async choose() {
    await inputs.observe('tbl_02', 8, 'vacant', 'ready');
    await inputs.write('/host/parties', { size: 4, status: 'waiting' });
    await inputs.staff(staff.ben, false);
    return readiness;
  } }));
  assert.equal(staffRows(await client.state(), staff.aisha.staff_id).length, 1);
});

test('restart recovers an action whose write acknowledgement was lost', async t => {
  for (const committed of [true, false]) {
    await t.test(committed ? 'committed before loss' : 'lost before commit', async () => {
      const attempts = [];
      const { client, worker } = await setup({
        async intercept(url, init, forward) {
          if (url.pathname === '/actions') {
            attempts.push(JSON.parse(init.body));
            if (attempts.length === 1) {
              if (committed) await forward(url, init);
              throw new Error('Action acknowledgement lost');
            }
          }
          return forward(url, init);
        },
      });
      const original = worker();
      await original.poll();
      await assert.rejects(original.idle(), /acknowledgement lost/);
      await run(worker({ choose() { assert.fail('The accepted decision should be reused'); } }));
      const state = await client.state();
      assert.equal(state.candidates.length, 1);
      assert.equal(state.tasks.length, 1);
      assert.equal(state.staff[0].committed_task_id, state.tasks[0].task_id);
      assert.equal(attempts.length, committed ? 1 : 2);
      if (!committed) assert.deepEqual(attempts[1], attempts[0]);
    });
  }
});

test('repeated proposals from two workers dispatch the accepted decision exactly once', { timeout: 1000 }, async () => {
  const originalReason = readiness.reason;
  const recorded = Promise.withResolvers();
  const proposed = Promise.withResolvers();
  const proposals = [];
  const { client, worker } = await setup({
    async intercept(url, init, forward) {
      if (url.pathname === '/decisions') {
        const body = JSON.parse(init.body);
        if (body.reason !== originalReason) await recorded.promise;
        const response = await forward(url, init);
        recorded.resolve();
        return response;
      }
      if (url.pathname === '/actions') {
        proposals.push(JSON.parse(init.body));
        if (proposals.length === 2) proposed.resolve();
        await proposed.promise;
      }
      return forward(url, init);
    },
  });
  await Promise.all([run(worker()), run(worker({ choose: () => ({ ...readiness, reason: 'Alternative rationale.' }) }))]);
  const state = await client.state();
  assert.equal(state.decisions.length, 1);
  assert.equal(state.candidates.length, 1);
  assert.equal(state.tasks.length, 1);
  assert.equal(state.tasks[0].reason, originalReason);
  assert.deepEqual(proposals[0], proposals[1]);
});

test('competing timed proposals cannot create duplicate work or double-book a server', async t => {
  for (const tableId of [timed.table_id, 'tbl_02']) {
    await t.test(tableId, { timeout: 1000 }, async () => {
      const committed = Promise.withResolvers();
      const { client, inputs, cue, worker } = await setup({
        async intercept(url, init, forward) {
          if (url.pathname !== '/actions') return forward(url, init);
          if (JSON.parse(init.body).incident_id === cue.incident_id) {
            await committed.promise;
            return forward(url, init);
          }
          const response = await forward(url, init);
          committed.resolve();
          return response;
        },
      });
      if (tableId !== timed.table_id) await inputs.observe(tableId, 6, 'occupied', 'unknown');
      const competingCue = await inputs.cue(tableId, 7);
      await run(worker());
      const state = await client.state();
      assert.equal(state.candidates.length, tableId === timed.table_id ? 1 : 2);
      assert.equal(state.tasks.length, 1);
      assert.equal(state.tasks[0].incident_id, competingCue.incident_id);
      assert.equal(state.staff[0].committed_task_id, state.tasks[0].task_id);
      assert.equal(state.decisions.find(item => item.incident_id === cue.incident_id).commit_result,
        tableId === timed.table_id ? 'duplicate_task' : 'pending');
    });
  }
});

test('a reset during dispatch discards the old session action', async () => {
  let reset;
  const { client, inputs, worker } = await setup({
    async intercept(url, init, forward) {
      if (url.pathname === '/actions') reset = await inputs.start('New fixture session');
      return forward(url, init);
    },
  });
  await run(worker());
  const state = await client.state();
  assert.equal(state.session_id, reset.session_id);
  assert.equal(state.decisions.length, 0);
  assert.equal(state.candidates.length, 0);
  assert.equal(staffRows(state).length, 0);
});

test('a timed check commits while a contextual inference is still in flight', { timeout: 1000 }, async () => {
  const contextualStarted = Promise.withResolvers();
  const contextualResponse = Promise.withResolvers();
  const committed = Promise.withResolvers();
  const { client, worker } = await setup({
    async intercept(url, init, forward) {
      const response = await forward(url, init);
      if (url.pathname === '/actions' && response.ok) committed.resolve();
      return response;
    },
  });
  const model = scriptedModel(async ({ kind }) => {
    if (kind === 'ranking') {
      contextualStarted.resolve();
      return contextualResponse.promise;
    }
    await contextualStarted.promise;
    return readiness;
  });
  const active = worker({ model, async onEvent({ event }) {
    if (event.type === 'table_state_changed') await model.choose({ kind: 'ranking' });
  } });
  await active.poll();
  try {
    await committed.promise;
    assert.equal(staffRows(await client.state(), staff.aisha.staff_id).length, 1);
  } finally {
    contextualResponse.resolve({ choice: 'rank_pending' });
    await active.idle();
  }
});

test('an old cue frame skips inference even when its table has been refreshed', async () => {
  const {client, inputs, worker} = await setup();
  await inputs.observe(timed.table_id, 21, 'occupied', 'unknown');
  await run(worker({choose() { assert.fail('The cue proof has aged out'); }}));
  const state = await client.state();
  assert.equal(state.tables[0].stale, false);
  assert.equal(state.decisions[0].status, 'invalid');
  assert.equal(state.decisions[0].model_output.started_at, null);
  assert.equal(state.candidates.length, 0);
});

test('newly available staff or a released hold dispatches the original timed candidate', async t => {
  for (const hold of [false, true]) {
    await t.test(hold ? 'hold released' : 'staff became available', async () => {
      const {client, inputs, cue, clock} = await setup({available: hold, hold});
      const modelInputs = [];
      const model = scriptedModel(input => {
        modelInputs.push(input.kind);
        return readiness;
      });
      const worker = createPartCWorker({client, model, clock});
      await run(worker);
      const before = await client.state();
      const [candidate] = before.candidates;
      const decision = before.decisions.find(item => item.kind === 'timed_check');
      assert.equal(candidate.status, 'pending');
      assert.equal(before.tasks.length, 0);

      if (hold) await inputs.write('/dispatch/hold', {hold: false});
      else await inputs.write(`/staff/${staff.aisha.staff_id}/availability`, {available: true});
      await run(worker);
      const after = await client.state();
      const [task] = after.tasks;
      assert.equal(after.tasks.length, 1);
      assert.equal(task.task_type, 'readiness_check');
      assert.equal(task.candidate_id, candidate.candidate_id);
      assert.equal(task.decision_id, decision.decision_id);
      assert.equal(task.incident_id, cue.incident_id);
      assert.equal(task.table_id, timed.table_id);
      assert.equal(task.assignee_staff_id, staff.aisha.staff_id);
      assert.deepEqual(modelInputs, ['timed_check']);
      assert.equal(after.decisions.find(item => item.decision_id === decision.decision_id).commit_result, 'assigned');
    });
  }
});

test('a timed check survives losing its first assignee at commit', async () => {
  const attempts = [];
  const {client, inputs, clock} = await setup({
    async intercept(url, init, forward) {
      if (url.pathname === '/actions') {
        attempts.push(JSON.parse(init.body));
        if (attempts.length === 1) {
          await inputs.write('/staff/' + staff.aisha.staff_id + '/availability', {available: false});
        }
      }
      return forward(url, init);
    },
  });
  await inputs.staff(staff.ben, true);
  let calls = 0;
  const worker = createPartCWorker({client, clock, model: {choose: async () => {
    calls++;
    return readiness;
  }}});
  await run(worker);
  await run(worker);
  const state = await client.state();
  assert.deepEqual(state.tasks.map(task => task.assignee_staff_id), [staff.ben.staff_id]);
  assert.equal(state.candidates.length, 1);
  assert.equal(calls, 1);
  assert.notEqual(attempts[0].command_id, attempts[1].command_id);
  assert.notEqual(attempts[0].proposal_id, attempts[1].proposal_id);
});
