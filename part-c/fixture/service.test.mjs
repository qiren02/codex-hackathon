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
