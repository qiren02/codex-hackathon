import { setTimeout as delay } from 'node:timers/promises';
import { StateClient } from './client.mjs';
import { approvedModel } from './runtime.mjs';

const base = process.env.FLOORMIND_STATE_URL;
if (!base) throw new Error('Set FLOORMIND_STATE_URL to the Part A state service URL.');
const url = new URL(base);
if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Use an HTTP(S) state service URL.');

const client = new StateClient(url);
if (process.argv.includes('--owner-summary')) {
  const {publishOwnerSummary} = await import('./owner.mjs');
  const state = await client.state();
  const events = await client.history(state.session_id);
  const result = await publishOwnerSummary(client, {state, events});
  console.log(JSON.stringify(result));
} else {
  await runWorker();
}

async function runWorker() {
  const model = await approvedModel();
  const {createPartCWorker} = await import('./operations.mjs');
  const worker = createPartCWorker({client, model});
  const lifetime = new AbortController();
  const stop = () => {
    lifetime.abort();
    worker.stop();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  let lastError;
  while (!lifetime.signal.aborted) {
    try {
      await worker.poll();
      lastError = undefined;
    } catch (error) {
      const detail = error.message;
      if (detail !== lastError) console.error(detail);
      lastError = detail;
    }
    try {
      await delay(lastError ? 1000 : 250, undefined, {signal: lifetime.signal});
    } catch (error) {
      if (error.name !== 'AbortError') throw error;
    }
  }
}
