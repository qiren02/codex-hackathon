import assert from 'node:assert/strict';
import test from 'node:test';

import { StateClient } from './client.mjs';

test('the client uses the Part A routes and exposes the current session on a stale request', async () => {
  const calls = [];
  const client = new StateClient('http://state.example.test/', {
    async fetchImpl(input, init) {
      const url = new URL(input);
      calls.push({ url, init });
      if (url.pathname === '/events') {
        return Response.json({ error: 'wrong_session', current_session_id: 'ses_new' }, { status: 409 });
      }
      return Response.json({ ok: true });
    },
  });
  assert.deepEqual(await client.state(), { ok: true });
  await assert.rejects(client.events('ses_old', 5), {
    status: 409,
    body: { error: 'wrong_session', current_session_id: 'ses_new' },
  });
  assert.deepEqual(await client.evidence('evd_01'), { ok: true });
  assert.deepEqual(await client.write('/decisions', { command_id: 'cmd_01' }), { ok: true });
  assert.deepEqual(calls.map(({ url, init }) => [init.method, url.pathname + url.search]), [
    ['GET', '/state'],
    ['GET', '/events?session_id=ses_old&after=5&limit=100'],
    ['GET', '/evidence/evd_01'],
    ['POST', '/decisions'],
  ]);
  assert.equal(calls[3].init.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[3].init.body), { command_id: 'cmd_01' });
});
