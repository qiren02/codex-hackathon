import { OperationsWorker } from './worker.mjs';
import { timedDispatch } from './timed-dispatch.mjs';
import { contextualOperations } from './context.mjs';
import { rankedAssignment } from './assignment.mjs';
import { physicalOutcomes } from './outcomes.mjs';

export function createPartCWorker({client, model, clock = Date.now}) {
  const options = {client, model, clock};
  const onContextEvent = contextualOperations({...options, onRanked: rankedAssignment(options)});
  const onOutcomeEvent = physicalOutcomes(options);
  return new OperationsWorker({
    ...options,
    onTimedDecision: timedDispatch(options),
    onEvent(event) {
      return Promise.all([onContextEvent(event), onOutcomeEvent(event)]);
    },
  });
}
