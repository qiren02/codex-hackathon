import { approvedModel } from './runtime.mjs';

const started = performance.now();
const controller = new AbortController();
const {signal} = controller;
const timeoutMs = 5000;
const timer = setTimeout(() => controller.abort(new DOMException('Inference smoke timed out.', 'TimeoutError')), timeoutMs);
const input = {
  kind: 'timed_check', options: ['check_readiness', 'wait'],
  facts: {
    mode: 'fixture',
    cue: {provenance: 'simulation', visibility: 'usable', confidence: 0.92, detections: {seated_count: 0}},
    table: {occupancy: 'occupied', readiness: 'unknown'},
  },
  evidence: {source_kind: 'fixture_script'},
  signal, expiresAt: new Date(Date.now() + timeoutMs).toISOString(),
};

try {
  const result = await Promise.race([
    approvedModel().then(model => {
      signal.throwIfAborted();
      return model.choose(input);
    }),
    new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true})),
  ]);
  if (!input.options.includes(result?.choice) || typeof result.reason !== 'string' || !result.reason.trim()) {
    throw new Error(result?.refusal ? 'Runtime refused the fixture input.' : 'Invalid structured choice.');
  }
  console.log(JSON.stringify({mode: 'actual_inference_fixture_input', choice: result.choice,
    elapsed_ms: Math.round(performance.now() - started), timeout: false}));
} catch (error) {
  console.error(JSON.stringify({mode: 'actual_inference_fixture_input', status: 'unverified',
    reason: error.message, elapsed_ms: Math.round(performance.now() - started), timeout: signal.aborted}));
  process.exitCode = 1;
} finally {
  clearTimeout(timer);
}
