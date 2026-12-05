import assert from 'node:assert/strict';
import test from 'node:test';

import { OperationsWorker } from './worker.mjs';

const wallTime = Date.parse('2026-12-04T04:00:00Z');

function timedFixture({ sessionId = 'ses_fixture_1', clock = () => wallTime, ttl = 20_000 } = {}) {
  const incident = {
    incident_id: 'inc_01',
    table_id: 'tbl_01',
    kind: 'likely_departure',
    status: 'open',
    opened_video_s: 30,
    expires_at: new Date(clock() + ttl).toISOString(),
    evidence_id: 'evd_0000000000000001',
    provenance: 'simulation',
  };
  const cue = {
    cursor: 1,
    event_id: 'evt_0000000000000001',
    type: 'likely_departure',
    session_id: sessionId,
    venue_id: 'venue_oshxona',
    segment_id: 'seg_1',
    received_at: new Date(clock()).toISOString(),
    video_time_s: 30,
    provenance: 'simulation',
    payload: { ...incident, visibility: 'usable' },
  };
  const feed = [cue];
  const decisions = [];
  const tables = [{
    table_id: incident.table_id,
    occupancy: 'occupied',
    readiness: null,
    table_rev: 2,
    provenance: 'simulation',
  }];
  const evidence = {
    evidence_id: incident.evidence_id,
    table_id: incident.table_id,
    segment_id: 'seg_1',
    video_time_s: 30,
    source_kind: 'fixture_script',
  };
  const writes = [];
  const client = {
    async state() {
      return structuredClone({
        session_id: sessionId,
        mode: 'fixture',
        video_time_s: cue.video_time_s,
        tables,
        incidents: [incident],
        decisions,
        candidates: [],
        tasks: [],
      });
    },
    async events(requestedSession, after) {
      assert.equal(requestedSession, sessionId);
      return { events: feed.filter(event => event.cursor > after) };
    },
    async evidence(evidenceId) {
      assert.equal(evidenceId, incident.evidence_id);
      return evidence;
    },
    async write(path, body) {
      writes.push({ path, body });
      assert.equal(path, '/decisions');
      assert.equal(body.session_id, sessionId);
      if (!decisions.some(previous => previous.decision_id === body.decision_id)) decisions.push(body);
      return { recorded: true, decision_id: body.decision_id };
    },
  };
  return { client, feed, decisions, incident, tables, writes, clock };
}

test('a labeled departure cue records a wait with its source evidence and creates no work', async () => {
  const fixture = timedFixture();
  const model = {
    async choose(input) {
      assert.equal(input.kind, 'timed_check');
      assert.deepEqual(input.options, ['check_readiness', 'wait']);
      assert.equal(input.evidence.source_kind, 'fixture_script');
      assert.equal(input.facts.cue.provenance, 'simulation');
      return { choice: 'wait', reason: 'Guests may only be away briefly' };
    },
  };
  const worker = new OperationsWorker({ client: fixture.client, model, clock: fixture.clock });
  await worker.poll();
  await worker.idle();

  const state = await fixture.client.state();
  assert.equal(state.decisions.length, 1);
  const [decision] = state.decisions;
  assert.deepEqual({
    kind: decision.kind,
    status: decision.status,
    choice: decision.choice,
    reason: decision.reason,
    evidence_ids: decision.evidence_ids,
    depends_on: decision.depends_on,
    raw_choice: decision.model_output.raw_choice,
  }, {
    kind: 'timed_check',
    status: 'ok',
    choice: 'wait',
    reason: 'Guests may only be away briefly',
    evidence_ids: ['evd_0000000000000001'],
    depends_on: { table_rev: { tbl_01: 2 } },
    raw_choice: 'wait',
  });
  assert.equal(state.candidates.length, 0);
  assert.equal(state.tasks.length, 0);
});

test('a refused model call remains inspectable without creating work', async () => {
  const fixture = timedFixture();
  const model = {
    async choose() {
      return { refusal: 'No supported inference' };
    },
  };
  const worker = new OperationsWorker({
    client: fixture.client,
    model,
    clock: fixture.clock,
    onTimedDecision() { assert.fail('refusal reached the action hook'); },
  });
  await worker.poll();
  await worker.idle();

  const [decision] = fixture.decisions;
  assert.equal(decision.status, 'failed');
  assert.match(decision.reason, /refus/i);
  assert.equal(decision.choice, null);
  assert.equal(decision.model_output.raw_choice, null);
  assert.equal(decision.model_output.raw_response.refusal, 'No supported inference');
  assert.equal(decision.model_output.timed_out, false);
});

test('an unsupported raw choice is visible without becoming a gate result', async () => {
  const fixture = timedFixture();
  const model = {
    async choose() {
      return { choice: 'clear_table', reason: 'Guessing' };
    },
  };
  const worker = new OperationsWorker({
    client: fixture.client,
    model,
    clock: fixture.clock,
    onTimedDecision() { assert.fail('invalid choice reached the action hook'); },
  });
  await worker.poll();
  await worker.idle();

  const [decision] = fixture.decisions;
  assert.equal(decision.status, 'invalid');
  assert.match(decision.reason, /invalid/i);
  assert.equal(decision.choice, null);
  assert.equal(decision.model_output.raw_choice, 'clear_table');
  assert.equal(decision.model_output.timed_out, false);
});

test('a decision is bounded by Part A’s deadline even if the model ignores cancellation', async () => {
  const fixture = timedFixture({ clock: Date.now, ttl: 100 });
  let signal;
  const model = {
    choose(input) {
      signal = input.signal;
      return new Promise(() => {});
    },
  };
  const worker = new OperationsWorker({
    client: fixture.client,
    model,
    clock: fixture.clock,
    onTimedDecision() { assert.fail('timed-out request reached the action hook'); },
  });
  await worker.poll();
  await worker.idle();

  const [decision] = fixture.decisions;
  assert.equal(signal.aborted, true);
  assert.equal(decision.status, 'late');
  assert.match(decision.reason, /deadline/i);
  assert.equal(decision.model_output.timed_out, true);
  assert.ok(decision.model_output.elapsed_ms >= 0);
  assert.ok(decision.model_output.started_at);
  assert.ok(decision.model_output.ended_at);
  assert.equal(decision.model_output.responded_at, null);
});

test('duplicates and a worker restart reuse the persisted logical decision', async () => {
  const fixture = timedFixture();
  fixture.feed.push({ ...fixture.feed[0], cursor: 2 });
  let requests = 0;
  const model = { async choose() {
    requests += 1;
    return { choice: 'wait', reason: 'Checking is premature' };
  } };
  const options = { client: fixture.client, model, clock: fixture.clock };
  const worker = new OperationsWorker(options);
  await worker.poll();
  await worker.idle();
  const restarted = new OperationsWorker(options);
  await restarted.poll();
  await restarted.idle();

  assert.equal(requests, 1);
  assert.equal(fixture.writes.length, 1);
});

test('a session reset aborts the old request and resumes at the new session’s cue', async () => {
  const old = timedFixture({ sessionId: 'ses_before_reset' });
  const current = timedFixture({ sessionId: 'ses_after_reset' });
  let fixture = old;
  const client = Object.fromEntries(Object.keys(old.client).map(key => [
    key, (...args) => fixture.client[key](...args),
  ]));
  const started = Promise.withResolvers();
  const oldResponse = Promise.withResolvers();
  const model = { async choose(input) {
    if (input.facts.session_id === 'ses_before_reset') {
      started.resolve(input.signal);
      return oldResponse.promise;
    }
    return { choice: 'wait', reason: 'A new fixture cue may be a brief absence' };
  } };
  const worker = new OperationsWorker({ client, model, clock: old.clock });
  await worker.poll();
  const oldSignal = await started.promise;
  fixture = current;
  await worker.poll();
  oldResponse.resolve({ choice: 'check_readiness', reason: 'Old response' });
  await worker.idle();

  assert.equal(oldSignal.aborted, true);
  assert.equal(old.writes.length, 0);
  assert.equal(current.decisions.length, 1);
  assert.equal(current.decisions[0].session_id, 'ses_after_reset');
});

test('a cue committed after the first snapshot is still processed', async () => {
  const fixture = timedFixture();
  let stateReads = 0;
  const client = {
    ...fixture.client,
    async state() {
      const snapshot = await fixture.client.state();
      if (++stateReads === 1) snapshot.incidents = [];
      return snapshot;
    },
  };
  const model = { async choose() { return { choice: 'wait', reason: 'Checking is premature' }; } };
  const worker = new OperationsWorker({ client, model, clock: fixture.clock });
  await worker.poll();
  await worker.idle();
  assert.equal(fixture.decisions.length, 1);
});

test('a transient decision write failure is retried with the same choice and command ID', async () => {
  const fixture = timedFixture();
  const attempts = [];
  let requests = 0;
  const client = {
    ...fixture.client,
    async write(path, body) {
      attempts.push(body);
      if (attempts.length === 1) throw new Error('Connection dropped before acknowledgement');
      return fixture.client.write(path, body);
    },
  };
  const model = { async choose() {
    requests += 1;
    return { choice: 'wait', reason: 'Checking is premature' };
  } };
  const worker = new OperationsWorker({ client, model, clock: fixture.clock });
  await worker.poll();
  await assert.rejects(worker.idle(), /connection dropped/i);
  await worker.poll();
  await worker.idle();

  assert.equal(requests, 1);
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0], attempts[1]);
  assert.equal(fixture.decisions.length, 1);
});

test('a restart resumes an accepted check whose action was interrupted without a new model call', async () => {
  const fixture = timedFixture();
  let requests = 0;
  const model = { async choose() {
    requests++;
    return { choice: 'check_readiness', reason: 'An inspection could confirm readiness' };
  } };
  const options = { client: fixture.client, model, clock: fixture.clock };
  const first = new OperationsWorker({
    ...options,
    onTimedDecision() { throw new Error('Process stopped before action'); },
  });
  await first.poll();
  await assert.rejects(first.idle(), /process stopped/i);

  const actionIntents = [];
  const recovered = new OperationsWorker({
    ...options,
    onTimedDecision({ decision }) { actionIntents.push(decision.decision_id); },
  });
  await recovered.poll();
  await recovered.idle();

  assert.equal(requests, 1);
  assert.equal(fixture.writes.length, 1);
  assert.deepEqual(actionIntents, [fixture.decisions[0].decision_id]);
});

test('an invalid timed response remains serializable and drops adapter diagnostics', async () => {
  const {client, clock, decisions} = timedFixture();
  const worker = new OperationsWorker({client, clock, model: {choose() {
    return {choice: 1n, reason: 'Malformed choice', diagnostics: 'private diagnostic'};
  }}});
  await worker.poll();
  await worker.idle();
  const record = decisions[0];
  assert.equal(record.status, 'invalid');
  assert.equal(record.model_output.raw_choice, null);
  assert.ok(!JSON.stringify(record).includes('private diagnostic'));
});
