import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { StateClient } from '../client.mjs';
import { OperationsWorker } from '../worker.mjs';
import { timedDispatch } from '../timed-dispatch.mjs';
import { scriptedModel } from '../runtime.mjs';
import { startFixture } from './service.mjs';
import { startTimedWorld, readHistory } from './timed-world.mjs';
import { timedMeasurement } from './timing.mjs';

const page = await readFile(new URL('view.html', import.meta.url), 'utf8');
const renders = [];
const server = await startFixture({
  page, port: Number(process.env.FLOORMIND_FIXTURE_PORT ?? 0),
  onRender: record => { if (record?.mode === 'fixture_browser') renders.push(record); },
});
const client = new StateClient(server.url);
const worker = new OperationsWorker({
  client, model: scriptedModel(() => ({choice: 'check_readiness', reason: 'Check table readiness after a likely departure.'})),
  onTimedDecision: timedDispatch({client}),
});
const dialogue = createInterface({input: process.stdin, output: process.stdout});
try {
  const scenario = await startTimedWorld(client, 'T1 fixture · timed readiness');
  console.log(server.url);
  await dialogue.question('Open the fixture page, select Aisha, and make the Staff work panel visible. Press Enter to send the cue. ');
  await scenario.cue();
  await worker.poll();
  await worker.idle();
  const state = await client.state();
  const events = await readHistory(client, state.session_id);
  await dialogue.question('Wait for First actionable render in Run evidence. Press Enter to record the result and close. ');
  console.log(JSON.stringify(timedMeasurement(state, events, renders)));
} finally {
  dialogue.close();
  await server.close();
}
