import assert from 'node:assert/strict';
import test from 'node:test';
import { StateClient } from './client.mjs';
import { contextualOperations } from './context.mjs';
import { contextWorld } from './fixture/context-world.mjs';
import { createFixture } from './fixture/service.mjs';
import { createModel } from './openai-decisions.mjs';
import { scriptedModel } from './runtime.mjs';
import { createPartCWorker } from './operations.mjs';
import { OperationsWorker } from './worker.mjs';

async function setup({alternativeReady = false, choose, onRanked, model: suppliedModel} = {}) {
  const fixture = createFixture();
  const client = new StateClient('http://fixture.local', {fetchImpl: fixture.fetch});
  const scenario = await contextWorld(client, {alternativeReady});
  const model = suppliedModel ?? scriptedModel(choose ?? (({facts, options}) => {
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

test('the Decisions request distinguishes F1b ready seating and publishes the matching order after host check-in', async () => {
  for (const alternativeReady of [false, true]) {
    const requests = [];
    const model = createModel({env: {OPENAI_API_KEY: 'fixture-key'}, fetchImpl: async (_url, {body}) => {
      const request = JSON.parse(body);
      const {waiting_parties: parties} = request.input[0].content[0].data;
      const [{name, choices}] = request.questions;
      requests.push({parties, choices});
      const needsClearing = parties.some(party => party.ready_alternatives.length === 0);
      return Response.json({answers: [{type: 'choice', name, choice: choices[needsClearing ? 1 : 0].value}]});
    }});
    const {bothPending, scenario, run} = await setup({alternativeReady, model});
    const before = await bothPending();
    assert.deepEqual(before.ranking.candidate_ids, ['cnd_1', 'cnd_2']);
    assert.equal(before.candidates.filter(candidate => candidate.status === 'pending').length, 2);
    assert.deepEqual(requests[0].parties, []);

    await scenario.addDemand();
    const state = await run();
    const expected = alternativeReady ? ['cnd_1', 'cnd_2'] : ['cnd_2', 'cnd_1'];
    const request = requests.at(-1);
    assert.deepEqual(request.parties, [{
      size: 4,
      ready_alternatives: alternativeReady ? [{table_id: 'tbl_03', capacity: 4}] : [],
    }]);
    assert.deepEqual(request.choices.map(choice => choice.value), ['order:cnd_1,cnd_2', 'order:cnd_2,cnd_1', 'abstain']);
    assert.equal(state.ranking.status, 'current');
    assert.deepEqual(state.ranking.candidate_ids, expected);
    assert.match(state.ranking.items[0].reason, alternativeReady ? /T3 is ready and seats 4/ : /No suitable table is ready/);
    const audit = state.decisions.find(decision => decision.decision_id === state.ranking.decision_id);
    assert.equal(audit.model_output.raw_choice, `order:${expected.join(',')}`);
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

test('invalid, abstained and refused responses remain audit entries and leave the earlier ranking stale', async () => {
  const reason = 'Model reason retained for inspection.';
  for (const [response, status] of [
    [{choice: 'order:cnd_2,cnd_2', reason}, 'invalid'],
    [{choice: 'abstain', reason}, 'failed'],
    [{refusal: 'OpenAI Decisions declined to answer this question.'}, 'failed'],
  ]) {
    const {scenario, run, bothPending} = await setup({
      choose: ({options, facts}) => facts.waiting_parties.length ? response : {choice: options[0], reason},
    });
    const before = await bothPending();
    await scenario.addDemand();
    const state = await run();
    assert.equal(state.ranking.status, 'stale');
    assert.equal(state.ranking.decision_id, before.ranking.decision_id);
    const recorded = state.decisions.at(-1);
    assert.equal(recorded.model_output.raw_choice, response.choice ?? null);
    assert.equal(recorded.model_output.raw_response.refusal, response.refusal);
    assert.equal(recorded.status, status);
    assert.equal(recorded.candidate_ids, undefined);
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

test('a clearing proposal lost before commit retries on the next poll with the persisted decision', async () => {
  const fixture = createFixture();
  const attempts = [];
  const client = new StateClient('http://fixture.local', {
    fetchImpl(url, init) {
      if (url.pathname === '/actions') {
        attempts.push(JSON.parse(init.body));
        if (attempts.length === 1) throw new Error('Clearing action connection dropped');
      }
      return fixture.fetch(url, init);
    },
  });
  const scenario = await contextWorld(client);
  const model = scriptedModel(() => assert.fail('One pending candidate needs no inference'));
  const worker = createPartCWorker({client, model});
  await scenario.markClearing('tbl_01');
  await worker.poll();
  await assert.rejects(worker.idle(), /connection dropped/);
  const before = await client.state();
  const history = await client.history(before.session_id);
  assert.equal(history.at(-1).type, 'decision_recorded');
  assert.equal(before.candidates.length, 0);

  await worker.poll();
  await worker.idle();
  const after = await client.state();
  assert.equal(after.candidates.length, 1);
  assert.equal(after.candidates[0].table_id, 'tbl_01');
  assert.equal(after.candidates[0].decision_id, before.decisions[0].decision_id);
  assert.deepEqual(attempts, [attempts[0], attempts[0]]);
  assert.equal(after.decisions.filter(decision => decision.kind === 'hold').length, 1);
});

test('a failed assignment after a published ranking retries even when the ranking is unchanged', async () => {
  const fixture = createFixture();
  const attempts = [];
  const client = new StateClient('http://fixture.local', {
    fetchImpl(url, init) {
      if (url.pathname.endsWith('/assign')) {
        attempts.push(JSON.parse(init.body));
        if (attempts.length === 1) throw new Error('Assignment connection dropped');
      }
      return fixture.fetch(url, init);
    },
  });
  const scenario = await contextWorld(client);
  const model = scriptedModel(() => assert.fail('One pending candidate needs no inference'));
  const worker = createPartCWorker({client, model});
  await scenario.inputs.write('/dispatch/hold', {hold: false});
  await worker.poll();
  await worker.idle();
  await scenario.markClearing('tbl_01');
  await worker.poll();
  await assert.rejects(worker.idle(), /assignment connection dropped/i);
  const before = await client.state();
  assert.equal(before.ranking.status, 'current');
  assert.equal(before.tasks.length, 0);

  await worker.poll();
  await worker.idle();
  assert.deepEqual(attempts, [attempts[0], attempts[0]]);
  const events = await client.history(before.session_id);
  assert.deepEqual(events.at(-1).payload.reasons, ['verification_required']);
});

test('a failed contextual proposal has two retry attempts before waiting for new input', async () => {
  const fixture = createFixture();
  let attempts = 0;
  const client = new StateClient('http://fixture.local', {
    fetchImpl(url, init) {
      if (url.pathname === '/actions') {
        attempts++;
        throw new Error('Clearing action connection unavailable');
      }
      return fixture.fetch(url, init);
    },
  });
  const scenario = await contextWorld(client);
  const model = scriptedModel(() => assert.fail('One pending candidate needs no inference'));
  const worker = createPartCWorker({client, model});
  await scenario.markClearing('tbl_01');
  for (let attempt = 1; attempt <= 3; attempt++) {
    await worker.poll();
    await assert.rejects(worker.idle(), /connection unavailable/);
    assert.equal(attempts, attempt);
  }
  await worker.poll();
  await worker.idle();
  assert.equal(attempts, 3);
});

test('assignment is reconsidered when reading a newly accepted ranking fails', async () => {
  const fixture = createFixture();
  let readsAfterRanking;
  let assignmentAttempts = 0;
  const client = new StateClient('http://fixture.local', {
    fetchImpl(url, init) {
      if (url.pathname === '/decisions' && JSON.parse(init.body).kind === 'ranking') {
        readsAfterRanking = 0;
      }
      if (url.pathname === '/state' && readsAfterRanking !== undefined && ++readsAfterRanking === 2) {
        throw new Error('Accepted ranking snapshot unavailable');
      }
      if (url.pathname.endsWith('/assign')) assignmentAttempts++;
      return fixture.fetch(url, init);
    },
  });
  const scenario = await contextWorld(client);
  const model = scriptedModel(() => assert.fail('One pending candidate needs no inference'));
  const worker = createPartCWorker({client, model});
  await scenario.inputs.write('/dispatch/hold', {hold: false});
  await worker.poll();
  await worker.idle();
  await scenario.markClearing('tbl_01');
  await worker.poll();
  await assert.rejects(worker.idle(), /accepted ranking snapshot unavailable/i);
  assert.equal(assignmentAttempts, 0);

  await worker.poll();
  await worker.idle();
  assert.equal((await client.state()).ranking.status, 'current');
  assert.equal(assignmentAttempts, 1);
});

test('resuming playback evaluates fresh ranking evidence after an in-flight pause', {timeout: 3000}, async () => {
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  let calls = 0;
  const {scenario, worker, run, bothPending} = await setup({
    choose({options}) {
      if (++calls === 2) {
        started.resolve(options[0]);
        return response.promise;
      }
      return {choice: options[0], reason: 'Order the current clearing work.'};
    },
  });
  await bothPending();
  await scenario.addDemand();
  await worker.poll();
  const choice = await started.promise;
  await scenario.inputs.write('/observations', {kind: 'heartbeat', playback: 'paused', video_time_s: 60});
  await worker.poll();
  response.resolve({choice, reason: 'The order before the pause.'});
  await worker.idle();
  assert.equal(calls, 2);
  const paused = await run();
  assert.equal(paused.ranking.status, 'stale');
  assert.equal(paused.decisions.findLast(decision => decision.kind === 'ranking').status, 'late');
  await scenario.inputs.write('/observations', {kind: 'heartbeat', playback: 'playing', video_time_s: 60});
  const state = await run();
  assert.equal(calls, 3);
  assert.equal(state.ranking.status, 'current');
  assert.ok(state.ranking.items[0].evidence_ids.length > 0);
});

test('malformed ranking output stays auditable without serializing adapter diagnostics', async () => {
  const {bothPending} = await setup({choose: () => ({choice: 1n, reason: 'Malformed', extra: 'private diagnostic'})});
  const state = await bothPending();
  const invalid = state.decisions.findLast(decision => decision.kind === 'ranking');
  assert.equal(invalid.status, 'invalid');
  assert.equal(invalid.model_output.raw_choice, null);
  assert.ok(!JSON.stringify(invalid).includes('private diagnostic'));
});

test('the Decisions adapter audits an invalid ranking without replacing the stale order', async () => {
  const model = createModel({env: {OPENAI_API_KEY: 'fixture-key'}, fetchImpl: async (_url, {body}) => {
    const request = JSON.parse(body);
    const hasDemand = request.input[0].content[0].data.waiting_parties.length > 0;
    const choice = hasDemand ? 'order:cnd_2,cnd_2' : request.questions[0].choices[0].value;
    return Response.json({answers: [{type: 'choice', name: 'ranking_order', choice}]});
  }});
  const {bothPending, scenario, run} = await setup({model});
  const before = await bothPending();
  assert.equal(before.ranking.status, 'current');
  assert.equal(before.decisions.at(-1).model_output.raw_response.source, 'openai_decisions');

  await scenario.addDemand();
  const state = await run();
  assert.equal(state.ranking.status, 'stale');
  assert.equal(state.ranking.decision_id, before.ranking.decision_id);
  assert.equal(state.tasks.length, 0);
  const invalid = state.decisions.at(-1);
  assert.equal(invalid.status, 'invalid');
  assert.equal(invalid.model_output.raw_choice, 'order:cnd_2,cnd_2');
  assert.deepEqual(invalid.model_output.raw_response, {choice: 'order:cnd_2,cnd_2', source: 'openai_decisions'});
});
