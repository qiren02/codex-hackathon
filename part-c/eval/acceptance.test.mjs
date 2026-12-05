import assert from 'node:assert/strict';
import test from 'node:test';
import { StateClient } from '../client.mjs';
import { createPartCWorker } from '../operations.mjs';
import { contextWorld } from '../fixture/context-world.mjs';
import { fixtureInputs, world } from '../fixture/inputs.mjs';
import { createFixture } from '../fixture/service.mjs';

function connect(choose, intercept) {
  const fixture = createFixture();
  const client = new StateClient('http://fixture.local', {
    fetchImpl: (url, init) => intercept ? intercept(url, init, fixture.fetch) : fixture.fetch(url, init),
  });
  const worker = createPartCWorker({client, model: {choose}});
  async function poll() {
    await worker.poll();
    await worker.idle();
    return client.state();
  }
  return {client, worker, poll};
}

test('03.4 and 04.5: assignment refreshes the remaining ranking once and audit writes do not re-trigger it', async t => {
  const rankings = [];
  const {client, worker, poll} = connect(async request => {
    assert.equal(request.kind, 'ranking');
    rankings.push(request);
    return {choice: request.options[0], reason: 'Prioritize the stable queue.'};
  });
  t.after(() => worker.stop());

  const {inputs, markClearing} = await contextWorld(client);
  await markClearing('tbl_01');
  await poll();
  await markClearing('tbl_02');
  await poll();
  await inputs.observe('tbl_03', world.context.clearing.tbl_02, 'vacant', 'needs_clearing');
  const held = await poll();
  assert.equal(held.ranking.candidate_ids.length, 3);
  const firstId = held.ranking.candidate_ids[0];
  const beforeAssignment = rankings.length;
  await inputs.fixtureVerdict(firstId);
  await poll();
  assert.equal(rankings.length, beforeAssignment);
  await inputs.write('/dispatch/hold', {hold: false, reason: 'Acceptance eval'});
  let assigned = await poll();
  if (assigned.ranking.status !== 'current') assigned = await poll();
  assert.equal(assigned.tasks.length, 1);
  assert.equal(assigned.tasks[0].candidate_id, firstId);
  assert.deepEqual(new Set(assigned.ranking.candidate_ids), new Set(held.ranking.candidate_ids.slice(1)));
  assert.equal(rankings.length, beforeAssignment + 1);

  await inputs.refresh(assigned.video_time_s + 1);
  await inputs.write('/observations', {
    kind: 'heartbeat', video_time_s: assigned.video_time_s + 1, playback: 'playing',
  });
  await inputs.write('/decisions', {
    decision_id: 'dec_eval_audit', kind: 'hold', choice: 'wait', status: 'ok',
    reason: 'Audit-only eval record.', evidence_ids: [], depends_on: {},
  });
  const settled = await poll();
  assert.equal(rankings.length, beforeAssignment + 1);
  assert.equal(settled.ranking.decision_id, assigned.ranking.decision_id);
});

test('05.3: unsuitable evidence cannot resolve a completed readiness check', async t => {
  for (const variant of ['missing', 'stale', 'contradictory', 'duplicate frame', 'wrong session']) {
    await t.test(variant, async t => {
      let wrongSessionEvidenceId;
      let attemptedResolve = false;
      const {client, worker, poll} = connect(async ({kind}) => {
        assert.equal(kind, 'timed_check');
        return {choice: 'check_readiness', reason: 'Inspect the table.'};
      }, async (url, init, fetch) => {
        if (init.method === 'POST' && url.pathname.endsWith('/resolve')) attemptedResolve = true;
        const response = await fetch(url, init);
        if (wrongSessionEvidenceId && url.pathname === `/evidence/${wrongSessionEvidenceId}`) {
          return Response.json({...await response.json(), session_id: 'old-session'});
        }
        return response;
      });
      t.after(() => worker.stop());
      const inputs = fixtureInputs(client);
      await inputs.start('Outcome eligibility eval');
      await inputs.staff(world.staff.aisha, true);
      const tableId = world.timed.table_id;
      await inputs.observe(tableId, 0, 'occupied', 'unknown');
      await inputs.cue(tableId, 5);
      const {session_id: sessionId, tasks: [task]} = await poll();
      assert.ok(task);
      await inputs.write(`/tasks/${task.task_id}/report-done`, {
        staff_id: task.assignee_staff_id, outcome: 'table_ready',
      });
      await poll();

      let evidenceId;
      if (variant === 'stale' || variant === 'wrong session') {
        await inputs.observe(tableId, 6, 'vacant', 'ready');
        const state = await client.state();
        evidenceId = state.tables.find(item => item.table_id === tableId).evidence_id;
        if (variant === 'stale') {
          await inputs.write('/observations', {kind: 'heartbeat', video_time_s: 22, playback: 'playing'});
        } else {
          // Reject proof bearing a different session ID even when a valid current task exists.
          await assert.rejects(client.write(`/tasks/${task.task_id}/resolve`, {
            session_id: sessionId + '-old', command_id: 'fixture_old_session_resolve', evidence_id: evidenceId,
          }), error => error.status === 409 && error.body?.error === 'wrong_session');
          attemptedResolve = false;
          wrongSessionEvidenceId = evidenceId;
          const {tasks: [after]} = await poll();
          assert.equal(attemptedResolve, false);
          assert.equal(after.physical_outcome.status, 'pending');
          return;
        }
      } else if (variant === 'contradictory') {
        await inputs.observe(tableId, 6, 'occupied', 'unknown');
        evidenceId = (await client.state()).tables.find(item => item.table_id === tableId).evidence_id;
      } else if (variant === 'duplicate frame') {
        const current = (await client.state()).tables.find(item => item.table_id === tableId);
        const baseline = await client.evidence(current.evidence_id);
        await assert.rejects(
          inputs.observe(tableId, 6, 'vacant', 'ready', {frame_index: baseline.frame_index}),
          error => error.body?.reasons.includes('duplicate_frame'),
        );
        evidenceId = current.evidence_id;
      }

      await assert.rejects(inputs.write(`/tasks/${task.task_id}/resolve`, {evidence_id: evidenceId}),
        error => error.body?.reasons.includes('evidence_not_current'));
      const {tasks: [after], staff: [server]} = await poll();
      assert.equal(after.status, 'completed');
      assert.equal(after.physical_outcome.status, 'pending');
      assert.equal(server.committed_task_id, null);
    });
  }
});

test('03.4: demand and candidate mutations each invalidate in-flight ranking and coalesce one replacement', async t => {
  for (const variant of ['demand', 'candidate']) {
    await t.test(variant, {timeout: 2000}, async t => {
      const started = Promise.withResolvers();
      const oldResponse = Promise.withResolvers();
      const requests = [];
      const {client, worker, poll} = connect(async request => {
        requests.push(request);
        if (requests.length === 1) {
          started.resolve();
          return oldResponse.promise;
        }
        return {choice: request.options[0], reason: 'Reconsider updated facts.'};
      });
      t.after(() => worker.stop());
      const {inputs, markClearing} = await contextWorld(client);
      await markClearing('tbl_01');
      await poll();
      await markClearing('tbl_02');
      await worker.poll();
      await started.promise;

      if (variant === 'demand') {
        await inputs.write('/host/parties', {size: 4, status: 'waiting', source: 'fixture'});
      } else {
        await inputs.observe('tbl_03', world.context.clearing.tbl_02, 'vacant', 'needs_clearing');
      }
      const updated = await client.state();
      await inputs.refresh(updated.video_time_s);
      await worker.poll();
      oldResponse.resolve({choice: requests[0].options[0], reason: 'Superseded facts.'});

      await worker.idle();
      await poll();
      const final = await poll();
      assert.equal(requests.length, 2);
      assert.equal(final.ranking.status, 'current');
      assert.equal(final.tasks.length, 0);
      const late = final.decisions.filter(item => item.kind === 'ranking' && item.status === 'late');
      assert.equal(late.length, 1);
      assert.equal(late[0].model_output.raw_choice, requests[0].options[0]);
      assert.notEqual(final.ranking.decision_id, late[0].decision_id);
    });
  }
});
