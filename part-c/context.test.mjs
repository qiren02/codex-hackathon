import assert from 'node:assert/strict';
import test from 'node:test';
import { StateClient } from './client.mjs';
import { contextualOperations } from './context.mjs';
import { contextWorld } from './fixture/context-world.mjs';
import { createFixture } from './fixture/service.mjs';
import { scriptedModel } from './runtime.mjs';
import { OperationsWorker } from './worker.mjs';

async function setup({alternativeReady = false, choose, onRanked} = {}) {
  const fixture = createFixture();
  const client = new StateClient('http://fixture.local', {fetchImpl: fixture.fetch});
  const scenario = await contextWorld(client, {alternativeReady});
  const model = scriptedModel(choose ?? (({facts, options}) => {
    const party = facts.waiting_parties[0];
    const readyAlternative = party && facts.tables.some(table =>
      table.evidence_current && table.occupancy === 'vacant' && table.readiness === 'ready' && table.capacity >= party.size);
    return {
      choice: party && !readyAlternative ? options[1] : options[0],
      reason: 'Prioritize compatible seats for unmet demand, then the oldest clearing work.',
    };
  }));
  const worker = new OperationsWorker({client, model, onEvent: contextualOperations({client, model, onRanked})});
  const run = async () => {
    await worker.poll();
    await worker.idle();
    return client.state();
  };
  const bothPending = async () => {
    await scenario.markClearing('tbl_01');
    await run();
    await scenario.markClearing('tbl_02');
    return run();
  };
  return {client, scenario, worker, run, bothPending};
}

test('F1 and F1b publish the ordered queue while dispatch stays on hold', async () => {
  for (const alternativeReady of [false, true]) {
    const {client, scenario, run, bothPending} = await setup({alternativeReady});
    const before = await bothPending();
    assert.deepEqual(before.ranking.candidate_ids, ['cnd_1', 'cnd_2']);
    assert.deepEqual(before.candidates.map(candidate => candidate.table_id), ['tbl_01', 'tbl_02']);

    await scenario.addDemand();
    assert.equal((await client.state()).ranking.status, 'stale');
    const state = await run();
    const expected = alternativeReady ? ['cnd_1', 'cnd_2'] : ['cnd_2', 'cnd_1'];
    assert.equal(state.ranking.status, 'current');
    assert.deepEqual(state.ranking.candidate_ids, expected);
    assert.deepEqual(state.ranking.items.map(item => [item.candidate_id, item.rank]), [
      [expected[0], 1], [expected[1], 2],
    ]);
    const decision = state.decisions.find(item => item.decision_id === state.ranking.decision_id);
    assert.equal(decision.model_output.raw_choice, 'order:' + expected.join(','));
    assert.deepEqual(decision.depends_on, {
      table_rev: {tbl_01: 2, tbl_02: 2, tbl_03: 1, tbl_04: 1},
      demand_rev: 1, staff_rev: 3, candidate_rev: 2,
    });
    assert.ok(state.ranking.items[0].evidence_ids.includes(state.tables.find(table => table.table_id === 'tbl_03').evidence_id));
    assert.match(state.ranking.items[0].reason, /party of 4/i);
    assert.match(state.ranking.items[0].reason, alternativeReady ? /T3.*ready.*seats 4/i : /T4.*ready.*seats 2/i);
    assert.deepEqual(state.candidates.map(candidate => candidate.status), ['pending', 'pending']);
    assert.equal(state.tasks.length, 0);
  }
});

test('a suitable alternative arriving during inference supersedes the first response and queues one follow-up', async () => {
  let startDemandRanking;
  let finishOldRanking;
  const started = new Promise(resolve => { startDemandRanking = resolve; });
  const oldRanking = new Promise(resolve => { finishOldRanking = resolve; });
  const calls = [];
  const {client, scenario, worker, run, bothPending} = await setup({
    choose: ({options, facts}) => {
      calls.push({options, facts});
      if (calls.length === 2) {
        startDemandRanking();
        return oldRanking;
      }
      return {choice: options[0], reason: 'Use the original queue when demand is already covered.'};
    },
  });
  await bothPending();
  await scenario.addDemand();
  await worker.poll();
  await started;
  assert.deepEqual(calls[1].options, ['order:cnd_1,cnd_2', 'order:cnd_2,cnd_1', 'abstain']);

  await scenario.inputs.observe('tbl_03', 60, 'vacant', 'ready');
  await scenario.inputs.refresh(60);
  await worker.poll();
  finishOldRanking({choice: 'order:cnd_2,cnd_1', reason: 'The party needs a four-top.'});
  await worker.idle();
  const state = await client.state();
  assert.equal(state.ranking.status, 'current');
  assert.deepEqual(state.ranking.candidate_ids, ['cnd_1', 'cnd_2']);
  const late = state.decisions.filter(item => item.kind === 'ranking' && item.status === 'late');
  assert.equal(late.length, 1);
  assert.equal(late[0].model_output.raw_choice, 'order:cnd_2,cnd_1');
  assert.equal(late[0].candidate_ids, undefined);
  assert.equal(calls.length, 3);

  await scenario.inputs.refresh(65);
  await scenario.inputs.write('/observations', {kind: 'heartbeat', video_time_s: 65, playback: 'playing'});
  await run();
  assert.equal(calls.length, 3);
});

test('invalid and abstained responses remain audit entries and leave the earlier ranking stale', async () => {
  for (const rawChoice of ['order:cnd_2,cnd_2', 'abstain']) {
    const {scenario, run, bothPending} = await setup({
      choose: ({options, facts}) => ({
        choice: facts.waiting_parties.length ? rawChoice : options[0],
        reason: 'Model reason retained for inspection.',
      }),
    });
    const before = await bothPending();
    await scenario.addDemand();
    const state = await run();
    assert.equal(state.ranking.status, 'stale');
    assert.equal(state.ranking.decision_id, before.ranking.decision_id);
    assert.equal(state.decisions.at(-1).model_output.raw_choice, rawChoice);
    assert.equal(state.decisions.at(-1).status, rawChoice === 'abstain' ? 'failed' : 'invalid');
    assert.equal(state.decisions.at(-1).candidate_ids, undefined);
  }
});

test('release and verification reconsider assignment while keeping the current order', async () => {
  const accepted = [];
  const {client, scenario, run, bothPending} = await setup({
    onRanked: payload => accepted.push(payload),
  });
  await bothPending();
  const rankingId = (await client.state()).ranking.decision_id;
  accepted.length = 0;
  await scenario.release();
  await run();
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].event.type, 'dispatch_hold_changed');
  assert.equal(accepted[0].state.dispatch_hold.hold, false);
  assert.equal(accepted[0].state.ranking.decision_id, rankingId);
  await scenario.inputs.fixtureVerdict('cnd_1');
  await run();
  assert.equal(accepted.length, 2);
  assert.equal(accepted[1].event.type, 'candidate_verification_recorded');
  assert.equal(accepted[1].state.candidates[0].verification.verdict, 'supported');
  assert.equal(accepted[1].state.ranking.decision_id, rankingId);
  await run();
  assert.equal(accepted.length, 2);
});
