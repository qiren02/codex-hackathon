import { OperationsWorker } from './worker.mjs';
import { timedDispatch } from './timed-dispatch.mjs';
import { contextualOperations } from './context.mjs';
import { pendingTimedAssignment, rankedAssignment } from './assignment.mjs';
import { physicalOutcomes } from './outcomes.mjs';

export function createPartCWorker({client, model, clock = Date.now}) {
  const options = {client, model, clock};
  const onContextEvent = contextualOperations({...options, onRanked: rankedAssignment(options)});
  const continueTimed = pendingTimedAssignment(options);
  const onOutcomeEvent = physicalOutcomes(options);
  return new OperationsWorker({
    ...options,
    onTimedDecision: timedDispatch(options),
    onPoll(snapshot) {
      return Promise.all([continueTimed(snapshot), onContextEvent.retry(), onOutcomeEvent.retry()]);
    },
    onEvent(event) {
      return Promise.all([onContextEvent(event), onOutcomeEvent(event)]);
    },
  });
}
