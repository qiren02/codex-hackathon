import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { StateClient } from '../client.mjs';
import { OperationsWorker } from '../worker.mjs';
import { timedDispatch } from '../timed-dispatch.mjs';
import { scriptedModel } from '../runtime.mjs';
import { startFixture } from './service.mjs';
import { startTimedWorld, readHistory } from './timed-world.mjs';

const page = await readFile(new URL('view.html', import.meta.url), 'utf8');
const server = await startFixture({page, port: Number(process.env.FLOORMIND_FIXTURE_PORT ?? 0)});
const client = new StateClient(server.url);
const worker = new OperationsWorker({
  client, model: scriptedModel(() => ({choice: 'check_readiness', reason: 'Check table readiness after a likely departure.'})),
  onTimedDecision: timedDispatch({client}),
});
const dialogue = createInterface({input: process.stdin, output: process.stdout});
try {
  const scenario = await startTimedWorld(client, 'T1 fixture · timed readiness');
  console.log(server.url);
  await dialogue.question('Open the fixture page and make the Staff work panel visible. Press Enter to send the cue. ');
  await scenario.cue();
  await worker.poll();
  await worker.idle();
  const state = await client.state();
  const events = await readHistory(client, state.session_id);
  const cue = events.find(event => event.type === 'likely_departure');
  const decision = state.decisions.find(item => item.kind === 'timed_check');
  const task = state.tasks.find(item => item.task_type === 'readiness_check');
  console.log(JSON.stringify({
    mode: 'scripted_fixture', session_id: state.session_id, incident_id: cue.payload.incident_id,
    task_id: task?.task_id ?? null, cue_at: cue.committed_at,
    model_start_at: decision?.model_output.started_at, model_response_at: decision?.model_output.responded_at,
    assigned_at: task?.assigned_at ?? null, assignment_expires_at: cue.payload.expires_at,
  }));
  await dialogue.question('Capture floormind_first_actionable from the browser console. Press Enter to close. ');
} finally {
  dialogue.close();
  await server.close();
}
