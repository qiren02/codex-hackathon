import test from 'node:test';
import assert from 'node:assert/strict';
import { createFixture } from './service.mjs';

test('authoritative fixture rejects old-session writes and replays original command result', async () => {
  const fixture = createFixture();
  const write = (path, body) => fixture.fetch("http://fixture.local" + path, {
    method: 'POST', body: JSON.stringify(body),
  });
  const first = await (await write('/sessions', {command_id: 'one', mode: 'fixture'})).json();
  const repeat = await (await write('/sessions', {command_id: 'one', mode: 'fixture'})).json();
  assert.deepEqual(repeat, first);
  const second = await (await write('/sessions', {command_id: 'two', mode: 'fixture'})).json();
  assert.notEqual(second.session_id, first.session_id);
  const old = await write('/dispatch/hold', {session_id: first.session_id, command_id: 'old', hold: true});
  assert.equal(old.status, 409);
});

import { StateClient } from '../client.mjs';
import { fixtureInputs, world } from './inputs.mjs';

test('atomic readiness assignment reserves one server across two concurrent incidents', async () => {
  const fixture = createFixture();
  const client = new StateClient('http://fixture.local', {fetchImpl: fixture.fetch});
  const inputs = fixtureInputs(client);
  await inputs.start('competing proposals');
  await inputs.staff(world.staff.aisha, true);
  await inputs.observe('tbl_01', 0, 'occupied', 'unknown');
  await inputs.observe('tbl_02', 0, 'occupied', 'unknown');
  await inputs.cue('tbl_01', 5);
  await inputs.cue('tbl_02', 5);
  const state = await client.state();
  const proposals = [];
  for (const incident of state.incidents) {
    const id = 'dec_' + incident.incident_id;
    const evidence_ids = [incident.evidence_id];
    const depends_on = {table_rev: {[incident.table_id]: incident.table_rev}};
    await inputs.write('/decisions', {decision_id: id, kind: 'timed_check', incident_id: incident.incident_id,
      choice: 'check_readiness', reason: 'Confirm readiness', status: 'ok', evidence_ids, depends_on});
    proposals.push({
      proposal_id: 'prop_' + incident.incident_id, decision_id: id, incident_id: incident.incident_id,
      task_type: 'readiness_check', table_id: incident.table_id, evidence_ids, depends_on,
      assignee_staff_id: world.staff.aisha.staff_id, reason: 'Confirm readiness', expected_outcome: {readiness: 'ready'},
    });
  }
  const results = await Promise.allSettled(proposals.map(proposal => inputs.write('/actions', proposal)));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.deepEqual(results.find(result => result.status === 'rejected').reason.body.reasons, ['staff_busy']);
  assert.equal((await client.state()).tasks.length, 1);
});
