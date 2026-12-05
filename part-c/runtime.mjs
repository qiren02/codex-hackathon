import { pathToFileURL } from 'node:url';

export async function approvedModel(env = process.env) {
  if (!env.FLOORMIND_APPROVED_MODEL_ADAPTER) {
    throw new Error('Approved inference adapter is unavailable. Set FLOORMIND_APPROVED_MODEL_ADAPTER to the team-approved adapter path.');
  }
  const {createModel} = await import(pathToFileURL(env.FLOORMIND_APPROVED_MODEL_ADAPTER).href);
  if (typeof createModel !== 'function') throw new TypeError('Approved adapter must export createModel()');
  const model = await createModel({model: 'gpt-6-luna'});
  if (typeof model?.choose !== 'function') throw new TypeError('Approved adapter must return a model with choose(input)');
  return model;
}

export function scriptedModel(callback) {
  return {
    source: 'scripted_fixture',
    async choose(input) {
      if (input.signal?.aborted) throw input.signal.reason;
      const output = await callback(input);
      return {...output, source: 'scripted_fixture'};
    },
  };
}

// Record the choice before policy gating without storing the provider's response envelope.
export function auditModelResponse(response, source) {
  if (response == null) return null;
  return {
    ...(typeof response.choice === 'string' ? {choice: response.choice.slice(0, 512)} : {}),
    ...(typeof response.refusal === 'string' ? {refusal: response.refusal.slice(0, 512)} : {}),
    ...(source === 'scripted_fixture' || source === 'openai_decisions' ? {source} : {}),
  };
}
