import { approvedModel } from './runtime.mjs';

const started = performance.now();
const signal = AbortSignal.timeout(5000);
try {
  const model = await approvedModel();
  const input = {
    kind: 'timed_check', options: ['check_readiness', 'wait'],
    facts: {source_kind: 'fixture_script', visibility: 'usable', occupancy: 'occupied', visible_seated_count: 0},
    signal, expiresAt: new Date(Date.now() + 5000).toISOString(),
  };
  const result = await Promise.race([
    model.choose(input),
    new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true})),
  ]);
  if (!input.options.includes(result?.choice) || !result.reason?.trim()) throw new Error('Invalid structured choice');
  console.log(JSON.stringify({mode: 'actual_inference_fixture_input', choice: result.choice, elapsed_ms: Math.round(performance.now() - started), timeout: false}));
} catch (error) {
  console.error(JSON.stringify({mode: 'actual_inference_fixture_input', status: 'unverified',
    reason: error.message, elapsed_ms: Math.round(performance.now() - started), timeout: signal.aborted}));
  process.exitCode = 1;
}
