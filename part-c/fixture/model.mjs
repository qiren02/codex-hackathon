import { scriptedModel } from '../runtime.mjs';

export function rehearsalModel() {
  return scriptedModel(input => {
    if (input.kind === 'timed_check') {
      const timedChoice = input.facts.cue.confidence >= 0.8 ? 'check_readiness' : 'wait';
      return {choice: timedChoice, reason: timedChoice === 'wait'
        ? 'Allow time for guests to return after a brief absence.'
        : 'Check the table after a supported likely-departure cue.'};
    }

    const {candidates, waiting_parties: parties, tables} = input.facts;
    const order = candidates.map(candidate => candidate.candidate_id);
    const unmet = parties.find(party => !tables.some(table => table.capacity >= party.size
      && table.occupancy === 'vacant' && table.readiness === 'ready' && table.evidence_current));
    if (unmet) {
      const target = candidates.find(candidate => tables.some(table => table.table_id === candidate.table_id
        && table.capacity >= unmet.size));
      if (target) {
        const prioritized = [target.candidate_id, ...order.filter(id => id !== target.candidate_id)];
        const choice = `order:${prioritized.join(',')}`;
        if (input.options.includes(choice)) return {choice, reason: 'A waiting party has no suitable ready table.'};
      }
    }
    const baseline = `order:${order.join(',')}`;
    if (input.options.includes(baseline)) return {choice: baseline, reason: 'Use oldest work first.'};
    return {choice: 'abstain', reason: 'No supported ordering is available.'};
  });
}
